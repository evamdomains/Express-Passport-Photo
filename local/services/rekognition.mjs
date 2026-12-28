/**
 * AWS Rekognition stand-in: DetectFaces only, in the AWS JSON 1.1 wire format, so
 * the real SDK works with AWS_ENDPOINT_URL_REKOGNITION=<server>/rekognition.
 *
 * Eyeglasses and Sunglasses are deliberately absent from the answer: Vision can't
 * tell, and the browser stage already checks glasses with its own model.
 */
import { randomUUID } from 'node:crypto';
import { ensureVisionHelper } from './vision-helper.mjs';

/**
 * Height ÷ width of the less open eye. In the site's own sample photos closed eyes
 * measure up to 0.13 and open ones from 0.22; neutral poses start at 0.27.
 */
const EYES_OPEN_MIN = 0.17;

/**
 * Height ÷ width of the gap between the lips. Closed lips, including a gentle
 * smile, measure up to 0.19; visible teeth from 0.29.
 */
const MOUTH_OPEN_MIN = 0.26;

const amzJson = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amzn-requestid': randomUUID(), ...headers },
  });

const awsError = (status, type, message) =>
  amzJson({ __type: type, message }, status, { 'x-amzn-errortype': type });

/** A yes/no with a confidence of 50 at the threshold, rising to 99 well away from it. */
const verdict = (value, threshold) => ({
  Value: value >= threshold,
  Confidence: 50 + 49 * Math.min(1, Math.abs(value - threshold) / (threshold / 2)),
});

function toFaceDetail(face) {
  const { box, leftEyeOpenness: left, rightEyeOpenness: right, mouthOpenness: mouth } = face;
  return {
    BoundingBox: { Left: box.left, Top: box.top, Width: box.width, Height: box.height },
    // Left out when the feature wasn't found, rather than guessed.
    ...(left != null && right != null && { EyesOpen: verdict(Math.min(left, right), EYES_OPEN_MIN) }),
    ...(mouth != null && { MouthOpen: verdict(mouth, MOUTH_OPEN_MIN) }),
    Pose: { Roll: face.roll, Yaw: face.yaw, Pitch: face.pitch },
    // Brightness is the face's mean luma in percent. That puts the app's warnings
    // (below 30, above 90) where its own exposure check also starts failing photos.
    Quality: { Brightness: face.brightness, Sharpness: face.sharpness },
    Confidence: face.confidence * 100,
  };
}

const area = ({ box }) => box.width * box.height;

export function createRekognitionService({ dataDir, log = console }) {
  async function detectFaces(request) {
    const body = await request.json().catch(() => null);
    if (!body) return awsError(400, 'SerializationException', 'The request body is not valid JSON');
    const bytes = body.Image?.Bytes;
    if (typeof bytes !== 'string' || !bytes) {
      return awsError(400, 'InvalidParameterException', 'Image.Bytes is required (S3 objects are not supported locally)');
    }

    try {
      const helper = await ensureVisionHelper({ dataDir, log });
      const faces = await helper.faces(Buffer.from(bytes, 'base64'));
      // The app only examines the first face, so the main subject has to lead.
      return amzJson({ FaceDetails: faces.sort((a, b) => area(b) - area(a)).map(toFaceDetail) });
    } catch (err) {
      if (err.code === 'invalid_image') return awsError(400, 'InvalidImageFormatException', err.message);
      log.error('[rekognition]', err);
      return awsError(500, 'InternalServerError', err.message);
    }
  }

  return {
    name: 'rekognition',
    match: (pathname, method) => method === 'POST' && /^\/rekognition\/?$/.test(pathname),

    async handle(request) {
      const target = request.headers.get('x-amz-target') ?? '';
      if (target === 'RekognitionService.DetectFaces') return detectFaces(request);
      return awsError(400, 'UnknownOperationException', `Not available locally: ${target || 'missing X-Amz-Target'}`);
    },
  };
}

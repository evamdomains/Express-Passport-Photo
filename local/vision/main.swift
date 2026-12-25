// On-device stand-in for PhotoRoom (background removal) and AWS Rekognition
// (face attributes), built on macOS's Vision framework. Nothing leaves this Mac.
//
//   vision-helper segment <input> <output.png>   person on a transparent background
//   vision-helper faces <input>                  JSON description of every face
//
// Failures print {"code","message"} on stderr and exit non-zero.

import Accelerate
import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

struct Failure: Error {
    let code: String
    let message: String
}

/// Swift may free an object right after its last mention, even while a raw pointer
/// into it is still in use. `defer { keepAlive(x) }` holds it to the end of scope.
func keepAlive(_ object: AnyObject) {
    withExtendedLifetime(object) {}
}

// MARK: - Images

let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!

/// Refuse decompression bombs; the largest phone sensors are about 50 MP.
let maxPixels = 110_000_000

func rgbaContext(width: Int, height: Int) throws -> CGContext {
    guard let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: sRGB, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw Failure(code: "internal", message: "Not enough memory for a \(width)x\(height) image") }
    return context
}

/// Decode any format macOS knows (JPEG, PNG, WebP, HEIC), turned upright the way
/// browsers do it, as sRGB. The app maps face positions measured in the browser
/// onto our output, so this size and orientation must match the browser's exactly.
func loadUpright(_ path: String) throws -> CGContext {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let rawWidth = properties[kCGImagePropertyPixelWidth] as? Int,
          let rawHeight = properties[kCGImagePropertyPixelHeight] as? Int
    else { throw Failure(code: "invalid_image", message: "The file is not an image this Mac can read") }
    guard rawWidth * rawHeight <= maxPixels else {
        throw Failure(code: "invalid_image", message: "The image is too large (\(rawWidth)x\(rawHeight))")
    }
    guard let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
          CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete
    else { throw Failure(code: "invalid_image", message: "The image is damaged or incomplete") }

    let tag = (properties[kCGImagePropertyOrientation] as? UInt32).flatMap(CGImagePropertyOrientation.init) ?? .up
    let sideways = [.left, .leftMirrored, .right, .rightMirrored].contains(tag)
    let context = try rgbaContext(
        width: sideways ? image.height : image.width, height: sideways ? image.width : image.height)

    // White first: an upload that already has transparency should not turn black.
    context.setFillColor(CGColor(gray: 1, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: context.width, height: context.height))
    context.interpolationQuality = .none // 1:1 copy, so pixels stay exact
    context.concatenate(CIImage(cgImage: image).orientationTransform(for: tag))
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    return context
}

func scaledCopy(_ context: CGContext, longSide: Int) throws -> CGContext {
    let scale = Double(longSide) / Double(max(context.width, context.height))
    if scale >= 1 { return context }
    let small = try rgbaContext(
        width: max(1, Int((Double(context.width) * scale).rounded())),
        height: max(1, Int((Double(context.height) * scale).rounded())))
    small.interpolationQuality = .high
    small.draw(context.makeImage()!, in: CGRect(x: 0, y: 0, width: small.width, height: small.height))
    return small
}

// MARK: - Float planes (masks and colour channels, values 0...1)

final class Plane {
    let width: Int
    let height: Int
    let data: UnsafeMutablePointer<Float>

    init(_ width: Int, _ height: Int) {
        self.width = width
        self.height = height
        data = .allocate(capacity: width * height)
        data.initialize(repeating: 0, count: width * height)
    }

    deinit { data.deallocate() }

    var count: Int { width * height }

    var buffer: vImage_Buffer {
        vImage_Buffer(data: data, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width * 4)
    }

    /// New plane whose pixel i is `value(i)`.
    func mapped(_ value: (Int) -> Float) -> Plane {
        let out = Plane(width, height)
        for i in 0..<count { out.data[i] = value(i) }
        return out
    }

    func filtered(_ apply: (inout vImage_Buffer, inout vImage_Buffer) -> vImage_Error) -> Plane {
        let out = Plane(width, height)
        var src = buffer, dst = out.buffer
        precondition(apply(&src, &dst) == kvImageNoError)
        return out
    }

    /// Grow (max) or shrink (min) the bright area by `radius` pixels.
    func grown(_ radius: Int) -> Plane {
        let size = vImagePixelCount(radius * 2 + 1)
        return filtered { vImageMax_PlanarF(&$0, &$1, nil, 0, 0, size, size, vImage_Flags(kvImageEdgeExtend)) }
    }

    func shrunk(_ radius: Int) -> Plane {
        let size = vImagePixelCount(radius * 2 + 1)
        return filtered { vImageMin_PlanarF(&$0, &$1, nil, 0, 0, size, size, vImage_Flags(kvImageEdgeExtend)) }
    }

    func blurred(_ radius: Int) -> Plane {
        let sigma = Float(radius) / 2
        var kernel = (-radius...radius).map { exp(-Float($0 * $0) / (2 * sigma * sigma)) }
        let total = kernel.reduce(0, +)
        kernel = kernel.map { $0 / total }
        let size = UInt32(kernel.count)
        return filtered {
            vImageSepConvolve_PlanarF(&$0, &$1, nil, 0, 0, kernel, size, kernel, size, 0, 0, vImage_Flags(kvImageEdgeExtend))
        }
    }

    /// Vision's scaled masks fade out in the last few rows and columns, which would
    /// leave a pale line under the shoulders. Continue them from just inside instead.
    func withoutBorderFade() -> Plane {
        let margin = min(max(3, max(width, height) / 150), (min(width, height) - 1) / 2)
        let out = Plane(width, height)
        for y in 0..<height {
            let innerY = min(max(y, margin), height - 1 - margin)
            for x in 0..<width {
                let innerX = min(max(x, margin), width - 1 - margin)
                out.data[y * width + x] = max(data[y * width + x], data[innerY * width + innerX])
            }
        }
        return out
    }

    /// Smoothly interpolated value at pixel position (x, y).
    @inline(__always)
    func sample(_ x: Float, _ y: Float) -> Float {
        let cx = min(max(x, 0), Float(width - 1)), cy = min(max(y, 0), Float(height - 1))
        let x0 = Int(cx), y0 = Int(cy)
        let x1 = min(x0 + 1, width - 1), y1 = min(y0 + 1, height - 1)
        let fx = cx - Float(x0), fy = cy - Float(y0)
        let top = data[y0 * width + x0] * (1 - fx) + data[y0 * width + x1] * fx
        let bottom = data[y1 * width + x0] * (1 - fx) + data[y1 * width + x1] * fx
        return top * (1 - fy) + bottom * fy
    }
}

/// Copy a Vision mask into a plane of the given size.
func plane(from mask: CVPixelBuffer, width: Int, height: Int) -> Plane {
    CVPixelBufferLockBaseAddress(mask, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(mask, .readOnly) }
    let maskWidth = CVPixelBufferGetWidth(mask), maskHeight = CVPixelBufferGetHeight(mask)
    var src = vImage_Buffer(
        data: CVPixelBufferGetBaseAddress(mask), height: vImagePixelCount(maskHeight),
        width: vImagePixelCount(maskWidth), rowBytes: CVPixelBufferGetBytesPerRow(mask))
    let native = Plane(maskWidth, maskHeight)
    defer { keepAlive(native) }
    var dst = native.buffer
    if CVPixelBufferGetPixelFormatType(mask) == kCVPixelFormatType_OneComponent8 {
        vImageConvert_Planar8toPlanarF(&src, &dst, 1, 0, vImage_Flags(kvImageNoFlags))
    } else {
        vImageCopyBuffer(&src, &dst, 4, vImage_Flags(kvImageNoFlags))
    }
    if maskWidth == width, maskHeight == height { return native }
    let scaled = Plane(width, height)
    var out = scaled.buffer
    vImageScale_PlanarF(&dst, &out, nil, vImage_Flags(kvImageEdgeExtend))
    return scaled
}

func colourPlanes(_ context: CGContext) -> [Plane] {
    let pixels = context.data!.assumingMemoryBound(to: UInt8.self)
    let stride = context.bytesPerRow
    return (0..<3).map { channel in
        let out = Plane(context.width, context.height)
        for y in 0..<out.height {
            for x in 0..<out.width {
                out.data[y * out.width + x] = Float(pixels[y * stride + x * 4 + channel]) / 255
            }
        }
        return out
    }
}

// MARK: - Background removal

/// Masks are combined at this size; Vision's own masks are no finer than about 2000 px.
let workingSide = 2048

/// The instance mask fades out gradually; this makes it certain where it is mostly sure.
let instanceGain: Float = 1.6

/// Combined values at or below `clear` become fully transparent, at or above
/// `opaque` fully solid. Chosen by eye on hair against dark and patterned rooms.
let clear: Float = 0.2, opaque: Float = 0.95

/// How opaque each pixel of the person is.
///
/// Three Vision models are combined because each fails where another is good:
///  - person segmentation follows hair closely, but keeps furniture behind the person;
///  - the foreground mask drops furniture, but hugs a rim of whatever is behind the hair;
///  - the instance mask rejects that rim, but is too soft to use as an outline.
/// So a pixel must be accepted by all three.
func personAlpha(foreground: Plane, person: Plane, instances: Plane, faces: [CGRect]) -> Plane {
    let side = max(person.width, person.height)

    // Person segmentation can leave pinholes in shiny hair or plain clothes. Fill
    // those, but only well inside the foreground so outlines are not affected.
    let inside = foreground.shrunk(max(1, side / 50))
    let filled = person.grown(max(1, side / 40)).shrunk(max(1, side / 40))

    let alpha = person.mapped { i in
        let solid = max(person.data[i], min(inside.data[i], filled.data[i]))
        let agreed = min(solid, foreground.data[i], instances.data[i] * instanceGain)
        return min(max((agreed - clear) / (opaque - clear), 0), 1)
    }
    removeSpecks(alpha, faces: faces)
    return alpha
}

/// Clear islands that are not a person: a speck above the head would be measured
/// as the top of the hair. An island containing a face always stays, so that a
/// second person is still there for the later "multiple faces" check.
func removeSpecks(_ alpha: Plane, faces: [CGRect]) {
    let cell = max(1, max(alpha.width, alpha.height) / 512)
    let columns = (alpha.width + cell - 1) / cell, rows = (alpha.height + cell - 1) / cell
    var label = [Int](repeating: 0, count: columns * rows) // 0 empty, -1 unvisited
    var solid = [Bool](repeating: false, count: columns * rows)
    for y in 0..<alpha.height {
        for x in 0..<alpha.width where alpha.data[y * alpha.width + x] > 0.04 {
            let index = (y / cell) * columns + x / cell
            label[index] = -1
            if alpha.data[y * alpha.width + x] > 0.5 { solid[index] = true }
        }
    }

    var sizes = [0]
    for start in label.indices where label[start] == -1 {
        let id = sizes.count
        var queue = [start]
        label[start] = id
        var next = 0
        while next < queue.count {
            let cx = queue[next] % columns, cy = queue[next] / columns
            next += 1
            for ny in max(0, cy - 1)...min(rows - 1, cy + 1) {
                for nx in max(0, cx - 1)...min(columns - 1, cx + 1) where label[ny * columns + nx] == -1 {
                    label[ny * columns + nx] = id
                    queue.append(ny * columns + nx)
                }
            }
        }
        sizes.append(queue.count { solid[$0] }) // faint haze doesn't count
    }

    let largest = sizes.max()!
    var keep = sizes.map { $0 * 50 >= largest && $0 > 0 }
    for face in faces {
        let cx = min(max(Int(face.midX * Double(columns)), 0), columns - 1)
        let cy = min(max(Int(face.midY * Double(rows)), 0), rows - 1)
        keep[label[cy * columns + cx]] = true
    }
    keep[0] = false
    for y in 0..<alpha.height {
        for x in 0..<alpha.width where !keep[label[(y / cell) * columns + x / cell]] {
            alpha.data[y * alpha.width + x] = 0
        }
    }
}

/// Which person the centre of this face belongs to, if any.
func instance(at face: CGRect, in observation: VNInstanceMaskObservation) -> Int? {
    let labels = observation.instanceMask // one byte per pixel; 0 is background
    CVPixelBufferLockBaseAddress(labels, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(labels, .readOnly) }
    let width = CVPixelBufferGetWidth(labels), height = CVPixelBufferGetHeight(labels)
    let x = min(max(Int(face.midX * Double(width)), 0), width - 1)
    let y = min(max(Int(face.midY * Double(height)), 0), height - 1)
    let label = CVPixelBufferGetBaseAddress(labels)!
        .load(fromByteOffset: y * CVPixelBufferGetBytesPerRow(labels) + x, as: UInt8.self)
    return label == 0 ? nil : Int(label)
}

/// Blurred colour of the pixels that `weight` selects.
func spread(_ colour: Plane, weight: Plane, blurredWeight: Plane, radius: Int) -> Plane {
    let sum = colour.mapped { colour.data[$0] * weight.data[$0] }.blurred(radius)
    return sum.mapped { sum.data[$0] / max(blurredWeight.data[$0], 1e-5) }
}

func segment(input: String, output: String) throws {
    let full = try loadUpright(input)
    defer { keepAlive(full) }
    let work = try scaledCopy(full, longSide: workingSide)

    let foregroundRequest = VNGenerateForegroundInstanceMaskRequest()
    let personRequest = VNGeneratePersonSegmentationRequest()
    personRequest.qualityLevel = .accurate
    personRequest.outputPixelFormat = kCVPixelFormatType_OneComponent8
    let instanceRequest = VNGeneratePersonInstanceMaskRequest()
    let faceRequest = VNDetectFaceRectanglesRequest()
    let bodyRequest = VNDetectHumanRectanglesRequest()
    let handler = VNImageRequestHandler(cgImage: work.makeImage()!)
    try handler.perform([faceRequest, bodyRequest, foregroundRequest, personRequest, instanceRequest])

    // The masks alone can't tell "nobody here": they happily cut out a vase.
    let faces = (faceRequest.results ?? []).map { topLeft($0.boundingBox) }
    let noPerson = Failure(code: "no_person", message: "No person was found in the photo")
    guard !faces.isEmpty || !(bodyRequest.results ?? []).isEmpty,
          let foreground = foregroundRequest.results?.first,
          let person = personRequest.results?.first,
          let instances = instanceRequest.results?.first
    else { throw noPerson }

    let width = work.width, height = work.height
    func mask(_ observation: VNInstanceMaskObservation, _ members: IndexSet? = nil) throws -> Plane {
        let buffer = try observation.generateScaledMaskForImage(
            forInstances: members ?? observation.allInstances, from: handler)
        return plane(from: buffer, width: width, height: height).withoutBorderFade()
    }

    // The foreground model may pick only the main subject. Quietly erasing a second
    // person would hide them from the later "multiple faces" check, so add them back.
    var foregroundPlane = try mask(foreground)
    for face in faces where foregroundPlane.sample(Float(face.midX) * Float(width), Float(face.midY) * Float(height)) < 0.5 {
        guard let member = instance(at: face, in: instances) else { continue }
        let current = foregroundPlane, missed = try mask(instances, IndexSet(integer: member))
        foregroundPlane = current.mapped { max(current.data[$0], missed.data[$0]) }
    }

    let alpha = personAlpha(
        foreground: foregroundPlane, person: plane(from: person.pixelBuffer, width: width, height: height),
        instances: try mask(instances), faces: faces)
    let solidPixels = (0..<alpha.count).count { alpha.data[$0] > 0.5 }
    guard solidPixels * 200 >= alpha.count else { throw noPerson } // under 0.5% of the photo

    // A half-transparent hair pixel still has the old background mixed into its
    // colour, which would show as a fringe on white. Estimate the nearby pure
    // person colour and pure background colour, then solve for the hair colour.
    let radius = max(2, max(width, height) / 100)
    let personWeight = alpha.mapped { pow(alpha.data[$0], 4) + 1e-4 * alpha.data[$0] }
    let backgroundWeight = alpha.mapped { pow(1 - alpha.data[$0], 4) }
    let blurredPerson = personWeight.blurred(radius), blurredBackground = backgroundWeight.blurred(radius)
    let colours = colourPlanes(work)
    let personColour = colours.map { spread($0, weight: personWeight, blurredWeight: blurredPerson, radius: radius) }
    let backgroundColour = colours.map { spread($0, weight: backgroundWeight, blurredWeight: blurredBackground, radius: radius) }

    // Write the result at the original size, over the original pixels.
    let pixels = full.data!.assumingMemoryBound(to: UInt8.self)
    let stride = full.bytesPerRow, fullWidth = full.width
    let scaleX = Float(width) / Float(full.width), scaleY = Float(height) / Float(full.height)
    DispatchQueue.concurrentPerform(iterations: full.height) { y in
        let sy = (Float(y) + 0.5) * scaleY - 0.5
        for x in 0..<fullWidth {
            let pixel = pixels + y * stride + x * 4
            let sx = (Float(x) + 0.5) * scaleX - 0.5
            let a = alpha.sample(sx, sy)
            let opacity = UInt8(a * 255 + 0.5)
            pixel[3] = opacity
            if opacity == 0 {
                (pixel[0], pixel[1], pixel[2]) = (0, 0, 0) // don't leak the background
            } else if opacity < 255 {
                for c in 0..<3 {
                    let person = personColour[c].sample(sx, sy), background = backgroundColour[c].sample(sx, sy)
                    let residue = Float(pixel[c]) / 255 - a * person - (1 - a) * background
                    pixel[c] = UInt8(min(max(person + a * residue, 0), 1) * 255 + 0.5)
                }
            }
        }
    }

    // `.last` = straight alpha. (`full` can't make this image itself: Core
    // Graphics contexts only support premultiplied.)
    let data = Data(bytesNoCopy: pixels, count: stride * full.height, deallocator: .none)
    guard let provider = CGDataProvider(data: data as CFData),
          let image = CGImage(
            width: full.width, height: full.height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: stride,
            space: sRGB, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
            provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent),
          let destination = CGImageDestinationCreateWithURL(
            URL(fileURLWithPath: output) as CFURL, UTType.png.identifier as CFString, 1, nil)
    else { throw Failure(code: "internal", message: "Could not create the output image") }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else {
        throw Failure(code: "internal", message: "Could not write \(output)")
    }
}

// MARK: - Faces

/// Vision counts y from the bottom; the app (and Rekognition) from the top.
func topLeft(_ box: CGRect) -> CGRect {
    CGRect(x: box.minX, y: 1 - box.maxY, width: box.width, height: box.height)
}

/// Height ÷ width of an eye or mouth outline, measured along the tilted face so
/// that a tilted head doesn't look like wide-open eyes.
func openness(_ region: VNFaceLandmarkRegion2D?, imageSize: CGSize, roll: Double) -> Double? {
    guard let points = region?.pointsInImage(imageSize: imageSize), points.count > 2 else { return nil }
    let along = points.map { $0.x * cos(roll) + $0.y * sin(roll) }
    let across = points.map { $0.y * cos(roll) - $0.x * sin(roll) }
    let width = along.max()! - along.min()!
    return width > 0 ? (across.max()! - across.min()!) / width : nil
}

/// Mean luma and edge energy over the face, both 0...100.
func quality(_ image: CGImage, box: CGRect) -> (brightness: Double, sharpness: Double) {
    // Skip the outer rim of the box, which is hair and background.
    let area = CGRect(
        x: box.minX * Double(image.width), y: box.minY * Double(image.height),
        width: box.width * Double(image.width), height: box.height * Double(image.height))
    let side = 200
    guard let face = image.cropping(to: area.insetBy(dx: area.width * 0.12, dy: area.height * 0.08)),
          let context = CGContext(
            data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side,
            space: CGColorSpace(name: CGColorSpace.genericGrayGamma2_2)!, bitmapInfo: CGImageAlphaInfo.none.rawValue)
    else { return (0, 0) }
    defer { keepAlive(context) }
    context.interpolationQuality = .high
    context.draw(face, in: CGRect(x: 0, y: 0, width: side, height: side))
    let gray = context.data!.assumingMemoryBound(to: UInt8.self)

    var sum = 0.0, edges = 0.0
    for y in 0..<side {
        for x in 0..<side {
            let v = Double(gray[y * side + x])
            sum += v
            if x > 0, y > 0, x < side - 1, y < side - 1 {
                let around = Double(gray[y * side + x - 1]) + Double(gray[y * side + x + 1])
                    + Double(gray[(y - 1) * side + x]) + Double(gray[(y + 1) * side + x])
                edges += pow(around - 4 * v, 2)
            }
        }
    }
    let count = Double(side * side)
    return (sum / count / 2.55, min(100, (edges / count).squareRoot() * 10))
}

struct Face: Encodable {
    struct Box: Encodable { let left, top, width, height: Double }
    let box: Box
    let confidence: Double
    /// Degrees; 0 is upright and facing the camera.
    let roll, yaw, pitch: Double
    /// Height ÷ width of the opening; null when the feature wasn't located.
    let leftEyeOpenness, rightEyeOpenness, mouthOpenness: Double?
    let brightness, sharpness: Double
}

func faces(input: String) throws -> [Face] {
    let image = try loadUpright(input).makeImage()!
    let handler = VNImageRequestHandler(cgImage: image)
    let detect = VNDetectFaceRectanglesRequest()
    try handler.perform([detect])
    let found = detect.results ?? []
    if found.isEmpty { return [] }

    let landmarks = VNDetectFaceLandmarksRequest()
    landmarks.inputFaceObservations = found
    try handler.perform([landmarks])
    let detailed = Dictionary((landmarks.results ?? []).map { ($0.uuid, $0) }, uniquingKeysWith: { first, _ in first })

    let size = CGSize(width: image.width, height: image.height)
    return found.map { face in
        let box = topLeft(face.boundingBox)
        let marks = detailed[face.uuid]?.landmarks
        let roll = face.roll?.doubleValue ?? 0
        let (brightness, sharpness) = quality(image, box: box)
        return Face(
            box: .init(left: box.minX, top: box.minY, width: box.width, height: box.height),
            confidence: Double(face.confidence),
            roll: roll * 180 / .pi,
            yaw: (face.yaw?.doubleValue ?? 0) * 180 / .pi,
            pitch: (face.pitch?.doubleValue ?? 0) * 180 / .pi,
            leftEyeOpenness: openness(marks?.leftEye, imageSize: size, roll: roll),
            rightEyeOpenness: openness(marks?.rightEye, imageSize: size, roll: roll),
            mouthOpenness: openness(marks?.innerLips, imageSize: size, roll: roll),
            brightness: brightness, sharpness: sharpness)
    }
}

// MARK: - Command line

func run(_ arguments: [String]) throws {
    switch (arguments.first, arguments.count) {
    case ("segment", 3):
        try segment(input: arguments[1], output: arguments[2])
    case ("faces", 2):
        FileHandle.standardOutput.write(try JSONEncoder().encode(["faces": try faces(input: arguments[1])]))
    default:
        throw Failure(code: "usage", message: "Usage: vision-helper segment <input> <output.png> | faces <input>")
    }
}

umask(0o077) // the output is someone's passport photo
do {
    try run(Array(CommandLine.arguments.dropFirst()))
} catch {
    let failure = error as? Failure ?? Failure(code: "internal", message: "\(error)")
    let report = try! JSONEncoder().encode(["code": failure.code, "message": failure.message])
    FileHandle.standardError.write(Data("\n".utf8) + report) // own line, after any system logging
    exit(failure.code == "no_person" ? 3 : failure.code == "invalid_image" ? 2 : 1)
}

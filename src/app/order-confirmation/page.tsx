import type { Metadata } from 'next';
import OrderConfirmation from '@/components/OrderConfirmation';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  title: 'Order Confirmed' };

export default function OrderConfirmationPage() {
  return (
    <div className="max-w-2xl mx-auto px-4 py-16">
      <OrderConfirmation />
    </div>
  );
}

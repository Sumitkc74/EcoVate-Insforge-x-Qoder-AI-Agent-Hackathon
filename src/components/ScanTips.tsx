/**
 * Scan-photo tips card, extracted from the scan page.
 * Markup and copy unchanged.
 */
export default function ScanTips() {
  return (
    <div className="bg-blue-50 rounded-xl p-4">
      <h2 className="font-semibold text-blue-900 mb-2 flex items-center">
        <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
        Tips for best results
      </h2>
      <ul className="text-sm text-blue-800 space-y-1">
        <li>• Ensure good lighting</li>
        <li>• Capture the entire packaging</li>
        <li>• Include any recycling labels</li>
        <li>• Keep the image in focus</li>
      </ul>
    </div>
  );
}

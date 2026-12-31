/**
 * Results page tab bar and Details panel, extracted from the
 * results page. Markup, classes and ARIA wiring are unchanged;
 * the four tab buttons are data-driven instead of repeated.
 */

'use client';

import { type ScanResult } from '@/lib/data/supabase';

export type ResultsTab = 'details' | 'impact' | 'diy' | 'recycle';

const TABS: { id: ResultsTab; label: string }[] = [
  { id: 'details', label: 'Details' },
  { id: 'impact', label: 'Impact' },
  { id: 'diy', label: 'DIY Ideas' },
  { id: 'recycle', label: 'Recycle' },
];

export function ResultsTabBar({
  activeTab,
  onSelect,
}: {
  activeTab: ResultsTab;
  onSelect: (tab: ResultsTab) => void;
}) {
  return (
    <div
      className="flex border-b border-gray-200"
      role="tablist"
      aria-label="Scan results"
      onKeyDown={(event) => {
        const tabs = TABS.map((t) => t.id);
        const i = tabs.indexOf(activeTab);
        let next: number | null = null;
        if (event.key === 'ArrowRight') next = (i + 1) % tabs.length;
        if (event.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
        if (event.key === 'Home') next = 0;
        if (event.key === 'End') next = tabs.length - 1;
        if (next === null) return;
        event.preventDefault();
        onSelect(tabs[next]);
        document.getElementById(`tab-${tabs[next]}`)?.focus();
      }}
    >
      {TABS.map((tab) => (
        <button
          key={tab.id}
          id={`tab-${tab.id}`}
          role="tab"
          aria-selected={activeTab === tab.id}
          aria-controls={`panel-${tab.id}`}
          tabIndex={activeTab === tab.id ? 0 : -1}
          onClick={() => onSelect(tab.id)}
          className={`flex-1 py-4 px-4 text-sm font-medium transition-colors ${
            activeTab === tab.id
              ? 'text-green-700 border-b-2 border-green-700 bg-green-50'
              : 'text-gray-500 hover:text-gray-700'
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

export function ResultsDetailsPanel({ scanData }: { scanData: ScanResult }) {
  return (
  <div className="space-y-6" role="tabpanel" id="panel-details" aria-labelledby="tab-details">
    {/* Materials */}
    <div>
      <h2 className="font-semibold text-gray-900 mb-3 flex items-center">
        <svg className="w-5 h-5 mr-2 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
        </svg>
        Detected Materials
      </h2>
      <div className="flex flex-wrap gap-2">
        {scanData.detected_materials.map((material, idx) => (
          <span
            key={idx}
            className="px-3 py-1 bg-green-100 text-green-700 rounded-full text-sm font-medium"
          >
            {material}
          </span>
        ))}
      </div>
      {scanData.material_unknown && (
        <p className="text-xs text-amber-700 mt-2">
          Material uncertain — score is an estimate.
        </p>
      )}
    </div>

    {/* Label Text */}
    {scanData.label_text && (
      <div>
        <h2 className="font-semibold text-gray-900 mb-3 flex items-center">
          <svg className="w-5 h-5 mr-2 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" />
          </svg>
          Label Information
        </h2>
        <p className="text-gray-600 bg-gray-50 p-3 rounded-lg">{scanData.label_text}</p>
      </div>
    )}

    {/* Packaging Type */}
    <div>
      <h2 className="font-semibold text-gray-900 mb-3 flex items-center">
        <svg className="w-5 h-5 mr-2 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
        </svg>
        Packaging Type
      </h2>
      <p className="text-gray-600 capitalize bg-gray-50 p-3 rounded-lg">{scanData.packaging_type}</p>
    </div>
  </div>
  );
}

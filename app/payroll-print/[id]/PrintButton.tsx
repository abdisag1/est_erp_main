'use client'

export function PrintButton() {
  return (
    <button onClick={() => window.print()}
      className="px-4 py-2 rounded-lg text-sm font-medium text-white" style={{ background: '#134E4A' }}>
      Print / save as PDF
    </button>
  )
}

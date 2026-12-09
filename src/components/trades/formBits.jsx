// Shared form pieces for the trade form and its spread section.
export function Field({ label, error, children, optional, headerAction }) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <label className="flex items-center gap-1 text-xs text-gray-400 font-medium">
          {label}
          {optional && <span className="text-gray-600 font-normal">(optional)</span>}
        </label>
        {headerAction}
      </div>
      {children}
      {error && <p className="text-xs text-red-400 mt-1">{error}</p>}
    </div>
  )
}

export const inputCls = `w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white
  placeholder-gray-600 focus:outline-none focus:border-indigo-500 transition-colors`

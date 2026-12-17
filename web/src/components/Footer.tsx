export function Footer({ onAboutClick }: { onAboutClick: () => void }) {
  return (
    <footer className="mt-16 pt-5 pb-6 border-t border-slate-800/60 text-center text-xs text-slate-500">
      <button onClick={onAboutClick} className="hover:text-indigo-300 transition-colors">
        关于 blu-skill-manage · v{__APP_VERSION__}
      </button>
    </footer>
  )
}

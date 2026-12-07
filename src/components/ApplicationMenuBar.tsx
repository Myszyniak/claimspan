import type { ApplicationMenuSection } from '../shared/menu';

const SECTIONS: readonly ApplicationMenuSection[] = ['File', 'Edit', 'View', 'Window', 'Help'];

export function ApplicationMenuBar() {
  return <nav className="application-menu-bar" aria-label="Application menu">
    {SECTIONS.map((section) => <button type="button" key={section} onClick={() => void window.claimspanApi.popupApplicationMenu(section)}>{section}</button>)}
  </nav>;
}

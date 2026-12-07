import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EMOJI_GROUPS } from '../shared/laneAppearance';

export function EmojiPicker({ value, label, compact = false, onChange }: { value: string; label: string; compact?: boolean; onChange: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState(0);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { const target = event.target as Node; if (!root.current?.contains(target) && !popover.current?.contains(target)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', escape); };
  }, [open]);

  return <div className={`emoji-picker ${compact ? 'compact' : ''}`} ref={root}>
    <button ref={trigger} type="button" className="emoji-picker-trigger" aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => { if (!open) { const bounds = trigger.current?.getBoundingClientRect(); if (bounds) setPosition({ left: Math.max(8, Math.min(bounds.left, window.innerWidth - 310)), top: Math.min(bounds.bottom + 5, window.innerHeight - 245) }); } setOpen((current) => !current); }}>{value || '🏷️'}</button>
    {open && createPortal(<div ref={popover} className="emoji-picker-popover" role="dialog" aria-label="Choose emoji" style={position}>
      <div className="emoji-picker-categories" role="tablist" aria-label="Emoji categories">{EMOJI_GROUPS.map((item, index) => <button type="button" role="tab" aria-selected={group === index} key={item.id} className={group === index ? 'selected' : ''} title={item.label} onClick={() => setGroup(index)}>{item.icon}</button>)}</div>
      <div className="emoji-picker-category-label">{EMOJI_GROUPS[group].label}</div>
      <div className="emoji-picker-grid">{EMOJI_GROUPS[group].emoji.map((emoji, index) => <button type="button" key={`${emoji}-${index}`} className={value === emoji ? 'selected' : ''} title={emoji} aria-label={`Choose ${emoji}`} onClick={() => { onChange(emoji); setOpen(false); }}>{emoji}</button>)}</div>
    </div>, document.body)}
  </div>;
}

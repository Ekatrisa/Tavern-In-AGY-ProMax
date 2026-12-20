import React, { useEffect, useRef, useState } from 'react';

export interface ActionPopoverItem {
  id: string;
  icon?: string;
  label: string;
  title?: string;
  danger?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  onClick: () => void;
}

interface Props {
  items: ActionPopoverItem[];
  triggerLabel?: string;
  triggerTitle?: string;
  triggerClassName?: string;
  align?: 'left' | 'right';
  direction?: 'down' | 'up';
}

export function ActionPopover({
  items,
  triggerLabel = '⋯',
  triggerTitle = 'More actions',
  triggerClassName = 'pencil-btn st-more-btn',
  align = 'right',
  direction = 'down',
}: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (items.length === 0) return null;

  return (
    <div ref={wrapRef} className="st-popover-wrap">
      <button
        type="button"
        className={`${triggerClassName}${open ? ' is-open' : ''}`}
        title={triggerTitle}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {triggerLabel}
      </button>
      {open && (
        <div
          className={`st-popover-menu${align === 'left' ? ' align-left' : ''}${direction === 'up' ? ' open-up' : ''}`}
          role="menu"
          onClick={(e) => e.stopPropagation()}
        >
          {items.map((item) => (
            <React.Fragment key={item.id}>
              {item.dividerBefore && <div className="st-popover-divider" />}
              <button
                type="button"
                role="menuitem"
                className={`st-popover-item${item.danger ? ' is-danger' : ''}`}
                disabled={item.disabled}
                title={item.title}
                onClick={() => {
                  setOpen(false);
                  item.onClick();
                }}
              >
                {item.icon && <span className="st-popover-icon">{item.icon}</span>}
                <span>{item.label}</span>
              </button>
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

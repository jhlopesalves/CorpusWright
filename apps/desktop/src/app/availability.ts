/** Disable or enable a control, and give it back the focus that a disabled control loses. */
const focused = new WeakSet<HTMLElement>();

export function setDisabled(control: HTMLButtonElement | HTMLInputElement | HTMLSelectElement, disabled: boolean): void {
  if (control.disabled === disabled) return;
  if (disabled && document.activeElement === control) focused.add(control);
  control.disabled = disabled;
  if (disabled || !focused.has(control)) return;
  focused.delete(control);
  // Another control may have been used in the meantime.
  if (!document.activeElement || document.activeElement === document.body || document.activeElement === control) control.focus();
}

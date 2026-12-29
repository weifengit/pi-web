/**
 * Fired on `document` when the desktop orb collapses into its 72px ball window.
 * Body-portaled overlays (the composer usage popover) listen for it and close,
 * rather than trusting a synthetic outside press alone.
 */
export const ORB_COLLAPSED_EVENT = "pi-web:desktop-orb-collapsed";

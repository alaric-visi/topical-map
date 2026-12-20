type Props = Record<string, string | number | boolean>;

declare global {
  interface Window {
    plausible?: (event: string, options?: { props?: Props }) => void;
    posthog?: { capture: (event: string, props?: Props) => void };
  }
}

/**
 * Sends a product event to whichever analytics script the page loads
 * (Plausible or PostHog). Does nothing when neither is present.
 */
export function track(event: string, props?: Props): void {
  try {
    if (typeof window === 'undefined') return;
    window.plausible?.(event, props ? { props } : undefined);
    window.posthog?.capture(event, props);
  } catch {
    // Analytics must never break the tool.
  }
}

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as any).ResizeObserver ??= RO;

// jsdom has no PointerEvent; without one, pointer events arrive with no button or position.
if (typeof window !== 'undefined') (window as any).PointerEvent ??= class PointerEvent extends MouseEvent {};

// By default the site has no AI endpoint, as on a static deploy.
import { vi, beforeEach } from 'vitest';
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } })));
});

// jsdom's Blob/File lack text(), which every current browser has.
if (typeof Blob !== 'undefined' && !Blob.prototype.text) {
  Blob.prototype.text = function (this: Blob) {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(this);
    });
  };
}

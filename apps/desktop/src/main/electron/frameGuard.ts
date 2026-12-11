/**
 * A page a bot made (a chat's visual reply, a Dashboard card) runs in a sandboxed frame loaded from the computer's own
 * gateway. Its policy keeps its requests to the origins the person allowed, but a frame may still send itself
 * elsewhere (`location.href = …`), and the address would carry what it read: so a frame showing one of those pages
 * stays on it. Reloading the same page is fine; its links go to the browser through the window instead.
 */
const GATEWAY_PAGE = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/(pages|cloud-pages|dashboard-pages|hosted-dashboard-pages)\//;

const withoutHash = (url: string): string => url.split('#')[0]!;

/** Whether a frame now at `current` may go to `next`: not when it shows a bot's page and `next` is anywhere else. */
export function frameMayNavigate(current: string | undefined, next: string): boolean {
  if (!current || !GATEWAY_PAGE.test(current)) return true;
  return withoutHash(current) === withoutHash(next);
}

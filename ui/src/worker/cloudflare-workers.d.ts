/** The part of the runtime's own module that the Worker uses, stated here since its types clash with the DOM's. */
declare module "cloudflare:workers" {
  export class DurableObject {
    protected readonly ctx: {
      readonly storage: import("selfie-store/adapters/durable-object").DurableStorageLike & import("../backup/copy.ts").ReadableStorageLike & {
        deleteAll(): Promise<void>;
        getBookmarkForTime(time: number): Promise<string>;
        onNextSessionRestoreBookmark(bookmark: string): Promise<string>;
      };
      abort(reason: string): void;
    };
  }
}

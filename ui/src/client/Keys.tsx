import { VisuallyHidden } from "@primer/react";
import { KeybindingHint } from "@primer/react/experimental";

/** A key, as Primer draws one. */
export function Keys({ keys, onPrimary = false }: { readonly keys: string; readonly onPrimary?: boolean }) {
  return <KeybindingHint keys={keys} variant={onPrimary ? "onPrimary" : "normal"} />;
}

/** What a key does, in words that start with it, with that letter drawn as the key. */
export function KeyWord({ children: words, onPrimary = false }: { readonly children: string; readonly onPrimary?: boolean }) {
  return (
    <>
      <VisuallyHidden>{words}</VisuallyHidden>
      <span className="selfie-key-word" aria-hidden>
        <Keys keys={words[0]!.toLowerCase()} onPrimary={onPrimary} />
        {words.slice(1)}
      </span>
    </>
  );
}

import { KeybindingHint } from "@primer/react/experimental";

/** A key, as Primer draws one. */
export function Keys({ keys, onPrimary = false }: { readonly keys: string; readonly onPrimary?: boolean }) {
  return <KeybindingHint keys={keys} variant={onPrimary ? "onPrimary" : "normal"} />;
}

/** A button's words, after the key that presses it, which a screen reader leaves out of the button's name. */
export function Keyed({ keys, onPrimary = false, children }: { readonly keys: string; readonly onPrimary?: boolean; readonly children: string }) {
  return (
    <span className="selfie-keyed">
      <span aria-hidden>
        <Keys keys={keys} onPrimary={onPrimary} />
      </span>
      {children}
    </span>
  );
}

/** What a caller gave can't be used, and its message says why, in terms of only what they gave. So it may be shown to whoever sent it. */
export class InputError extends RangeError {
  override readonly name = "InputError";
}

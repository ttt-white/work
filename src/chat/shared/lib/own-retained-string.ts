/** Retained tails should not pin larger consumed buffers once sliced in V8. */
export function ownRetainedString(value: string): string {
  if (value.length < 13) {
    return value;
  }
  // Round-tripping through an owned UTF-16 buffer copies the string so it does not retain a
  // larger parent chunk while a reply keeps only its tail.
  let own = '';
  for (let index = 0; index < value.length; index += 4096) {
    own += value.slice(index, index + 4096);
  }
  return own;
}

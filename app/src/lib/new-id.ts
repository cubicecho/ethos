const HEX = 16;
const HEX_DIGITS_PER_BYTE = 2;

/** A UUID's bytes: six of time, two of version and counter, eight of variant and randomness. */
const UUID_BYTES = 16;
const TIME_BYTES = 6;
const BITS_PER_BYTE = 256;

/** The counter's 12 bits. It starts in the lower half, so a millisecond has room to count. */
const COUNTER_SIZE = 0x1000;
const COUNTER_START_MASK = 0x7ff;

const VERSION_7 = 0x70;
const VARIANT = 0x80;
const VARIANT_MASK = 0x3f;

/** The 32 hex digits in a UUID's five groups. */
const GROUPS = /^(.{8})(.{4})(.{4})(.{4})(.{12})$/;

let lastTime = 0;
let counter = 0;

function randomBytes(): Uint8Array {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error(
      "newId() needs crypto.getRandomValues. In React Native, import react-native-get-random-values at the app's entry.",
    );
  }
  return globalThis.crypto.getRandomValues(new Uint8Array(UUID_BYTES));
}

/**
 * The time and counter for the next id, always after the last one's: two ids made in the same
 * millisecond, or after the clock was set back, still sort in the order they were made.
 */
function tick(bytes: Uint8Array) {
  const now = Date.now();
  if (now > lastTime) {
    lastTime = now;
    counter = (((bytes[6] ?? 0) << 8) | (bytes[7] ?? 0)) & COUNTER_START_MASK;
    return;
  }
  counter += 1;
  if (counter === COUNTER_SIZE) {
    lastTime += 1;
    counter = 0;
  }
}

/**
 * A new UUIDv7, such as `01a22d88-ca70-7e6a-9e4a-8d8fc8d5dbe8`. Each one sorts after the one this
 * tab made before it.
 *
 * It is an id and not a secret: it tells when it was made. A token or a share link is random
 * bytes from the server.
 *
 * @throws Where there is no `crypto.getRandomValues`: React Native without a polyfill.
 */
export function newId(): string {
  const bytes = randomBytes();
  tick(bytes);

  let time = lastTime;
  for (let index = TIME_BYTES - 1; index >= 0; index -= 1) {
    bytes[index] = time % BITS_PER_BYTE;
    time = Math.floor(time / BITS_PER_BYTE);
  }
  bytes[6] = VERSION_7 | (counter >> 8);
  bytes[7] = counter & 0xff;
  bytes[8] = VARIANT | ((bytes[8] ?? 0) & VARIANT_MASK);

  const hex = Array.from(bytes, (byte) => byte.toString(HEX).padStart(HEX_DIGITS_PER_BYTE, '0')).join('');
  return hex.replace(GROUPS, '$1-$2-$3-$4-$5');
}

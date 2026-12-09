// Friendly game addresses like /g/taco-moon-42.
const A = [
  "taco", "pickle", "latke", "gelt", "candle", "sandy", "salty", "sunny", "cozy", "fuzzy", "golden", "jolly",
  "lucky", "mellow", "minty", "peachy", "plucky", "silly", "snowy", "sparkly", "spinny", "sleepy", "zesty", "brave",
  "coral", "teal", "misty", "dizzy", "happy", "toasty", "wiggly", "bouncy",
];
const B = [
  "moon", "star", "wave", "shell", "gull", "pup", "kitty", "owl", "bone", "donut", "beach", "tide", "cove",
  "cypress", "menorah", "dreidel", "jelly", "biscuit", "comet", "pebble", "otter", "seal", "crab", "kelp",
  "sprout", "muffin", "noodle", "waffle", "pretzel", "bagel", "puffin", "sunset",
];

function pick<T>(xs: T[]): T {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return xs[b[0] % xs.length];
}

export function newSlug(): string {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return `${pick(A)}-${pick(B)}-${(b[0] % 90) + 10}`;
}

export const SLUG_RE = /^[a-z]+-[a-z]+-\d{2,3}$/;

export function newToken(bytes = 18): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

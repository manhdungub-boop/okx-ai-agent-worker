const VALID_CAPABILITY = /^[A-Za-z0-9_-]{40,256}$/;

export function isValidOkxLiveInternalRpcCapability(value) {
  return typeof value === "string" && VALID_CAPABILITY.test(value);
}

export function assertOkxLiveInternalRpcCapability(value) {
  if (!isValidOkxLiveInternalRpcCapability(value)) {
    throw new Error("LIVE_INTERNAL_RPC_CAPABILITY_REQUIRED");
  }
  return value;
}

export function matchesOkxLiveInternalRpcCapability(presented, expected) {
  if (!isValidOkxLiveInternalRpcCapability(presented) ||
      !isValidOkxLiveInternalRpcCapability(expected)) return false;
  let difference = presented.length ^ expected.length;
  const length = Math.max(presented.length, expected.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (presented.charCodeAt(index) || 0) ^ (expected.charCodeAt(index) || 0);
  }
  return difference === 0;
}

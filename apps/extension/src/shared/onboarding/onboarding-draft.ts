/** Holds the PIN only between onboarding steps; never persisted. */
let pendingPin: string | undefined;

export function setPendingPin(pin: string): void {
  pendingPin = pin;
}

export function takePendingPin(): string | undefined {
  const value = pendingPin;
  pendingPin = undefined;
  return value;
}

export function peekPendingPin(): string | undefined {
  return pendingPin;
}

export function clearPendingPin(): void {
  pendingPin = undefined;
}

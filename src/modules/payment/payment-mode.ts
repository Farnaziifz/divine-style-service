export function mockPaymentsEnabled(env = process.env): boolean {
  const mode = env.PAYMENT_MODE?.trim().toLowerCase();
  if (mode === 'real') return false;
  if (mode === 'mock' && ['test', 'development'].includes(env.NODE_ENV ?? '')) {
    return true;
  }
  throw new Error(
    'Set PAYMENT_MODE=real. Mock payments require explicit development or test mode.',
  );
}

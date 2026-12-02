export function getAuthSecret(): string {
  const secret = process.env.NEXTAUTH_SECRET
  // Invalidate cookies created before the stricter credential checks.
  if (secret) return 'unisahel-credentials-v2:' + secret
  if (process.env.NODE_ENV === 'production') {
    throw new Error('NEXTAUTH_SECRET must be set in production')
  }
  return 'unisahel-credentials-v2:dev-only-insecure-secret-do-not-use-in-production'
}

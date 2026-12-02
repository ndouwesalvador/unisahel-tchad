import { getServerSession } from 'next-auth'
import type { Adapter } from 'next-auth/adapters'
import type { JWT } from 'next-auth/jwt'
import type { Session, User } from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import { PrismaAdapter } from '@auth/prisma-adapter'
import bcrypt from 'bcryptjs'
import { db } from '@/lib/db'
import { z } from 'zod'
import { getAuthSecret } from '@/lib/auth/secret'

export const authConfig = {
  secret: getAuthSecret(),
  adapter: PrismaAdapter(db) as Adapter,
  session: { strategy: 'jwt' as const },
  pages: {
    signIn: '/login',
    error: '/login',
  },
  providers: [
    Credentials({
      name: 'Credentials',
      credentials: {
        email: { label: 'Email', type: 'email', placeholder: 'admin@univ.td' },
        password: { label: 'Mot de passe', type: 'password' },
        login: { label: 'Login', type: 'text', placeholder: 'UNSH-2026-L1-000245' },
        pin: { label: 'Code PIN', type: 'text', placeholder: '123456' },
      },
      authorize: async (credentials) => {
        const parsed = z.union([
          z.object({ email: z.string().email(), password: z.string().min(6).max(100), login: z.never().optional(), pin: z.never().optional() }),
          z.object({ login: z.string().trim().min(1).max(180), pin: z.string().regex(/^\d{6}$/), email: z.never().optional(), password: z.never().optional() }),
        ]).safeParse(credentials)
        if (!parsed.success) return null
        const { email, password, login, pin } = parsed.data

        const userSelection = {
          id: true,
          email: true,
          passwordHash: true,
          login: true,
          pinHash: true,
          firstName: true,
          lastName: true,
          role: true,
          tenantId: true,
          photo: true,
          mustChangePassword: true,
          tenant: { select: { name: true, slug: true, academicSystem: true } },
        } as const

        let user
        if (email) {
          user = await db.user.findFirst({
            where: { email, isActive: true },
            select: userSelection,
          })
        } else if (login) {
          user = await db.user.findFirst({
            where: { login, isActive: true },
            select: userSelection,
          })
        } else {
          return null
        }

        if (!user) return null

        const isStudent = user.role === 'ETUDIANT' || user.role === 'ETUDIANT_SANTE'
        const secret = isStudent && login ? pin : !isStudent && email ? password : undefined
        const hash = isStudent ? user.pinHash : user.passwordHash
        if (!secret || !hash || !await bcrypt.compare(secret, hash)) return null

        return {
          id: user.id,
          email: user.email,
          name: `${user.firstName} ${user.lastName}`,
          firstName: user.firstName,
          lastName: user.lastName,
          role: user.role,
          tenantId: user.tenantId,
          tenantName: user.tenant?.name,
          tenantSlug: user.tenant?.slug,
          tenantAcademicSystem: user.tenant?.academicSystem,
          image: user.photo,
          mustChangePassword: user.mustChangePassword,
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user, trigger }: { token: JWT; user?: User; trigger?: 'signIn' | 'signUp' | 'update' }) {
      if (user) {
        const raw = user as unknown as Record<string, unknown>
        token.id = user.id
        token.role = raw.role as JWT['role']
        token.tenantId = raw.tenantId as string | null
        token.tenantName = raw.tenantName as string
        token.tenantSlug = raw.tenantSlug as string
        token.tenantAcademicSystem = raw.tenantAcademicSystem as string
        token.firstName = raw.firstName as JWT['firstName']
        token.lastName = raw.lastName as JWT['lastName']
        token.mustChangePassword = Boolean(raw.mustChangePassword)
      }
      // The client calls session.update() right after a successful password
      // change so the forced-change gate clears without a full re-login --
      // re-read from the DB rather than trusting client-supplied data.
      if (trigger === 'update' && token.id) {
        const dbUser = await db.user.findUnique({ where: { id: token.id as string }, select: { mustChangePassword: true } })
        if (dbUser) token.mustChangePassword = dbUser.mustChangePassword
      }
      return token
    },
    async session({ session, token }: { session: Session; token: JWT }) {
      if (session.user) {
        const raw = token as unknown as Record<string, unknown>
        session.user.id = raw.id as string
        session.user.role = raw.role as Session['user']['role']
        session.user.tenantId = raw.tenantId as string | null
        session.user.tenantName = raw.tenantName as string
        session.user.tenantSlug = raw.tenantSlug as string
        session.user.tenantAcademicSystem = raw.tenantAcademicSystem as string
        session.user.firstName = raw.firstName as Session['user']['firstName']
        session.user.lastName = raw.lastName as Session['user']['lastName']
        session.user.mustChangePassword = Boolean(raw.mustChangePassword)
      }
      return session
    },
  },
  events: {
    async signIn(message: { user: User; isNewUser?: boolean }) {
      const { user, isNewUser } = message
      if (!user?.id) return
      const raw = user as unknown as Record<string, unknown>
      const tenantId = raw.tenantId as string | null

      let ipAddress: string | undefined
      let userAgent: string | undefined
      try {
        const { headers } = await import('next/headers')
        const h = await headers()
        ipAddress = h.get('x-forwarded-for')?.split(',')[0].trim() || undefined
        userAgent = h.get('user-agent') || undefined
      } catch {
        // headers() is only available inside a request context - best effort only
      }

      // Do not make the user wait for the audit insert. Authentication has
      // already succeeded; the audit write is best effort and failures are
      // logged without turning a valid login into a timeout.
      void db.auditLog.create({
        data: {
          tenantId,
          userId: user.id,
          action: 'SIGN_IN',
          entity: 'User',
          entityId: user.id,
          ipAddress,
          details: JSON.stringify({ signInMethod: 'credentials', isNewUser, userAgent }),
        },
      }).catch((error) => console.error('Sign-in audit log error:', error))
    },
  },
}

export async function auth() {
  const session = await getServerSession(authConfig)
  if (!session?.user?.id) return null
  const account = await db.user.findUnique({ where: { id: session.user.id },
    select: { isActive: true, role: true, tenantId: true, mustChangePassword: true },
  })
  if (!account?.isActive || account.role !== session.user.role || account.tenantId !== session.user.tenantId) return null
  session.user.mustChangePassword = account.mustChangePassword
  return session
}

import { Prisma, PrismaClient } from '@prisma/client'

// A deploy verifies the live schema, never replays old migrations. Replaying
// the legacy department-only unique index breaks legitimate juries by level.
if (process.env.VERCEL_ENV === 'production' || process.argv.includes('--check')) {
  if (!process.env.DATABASE_URL || !process.env.DIRECT_URL) {
    throw new Error('Production database connection is missing; refusing to build')
  }

  const models = new Set([
    'Tenant', 'TenantSettings', 'User', 'AcademicYear', 'Program', 'Level',
    'Student', 'Teacher', 'AdministrativeRegistration', 'PedagogicalRegistration',
    'TeachingService', 'CurriculumVersion', 'Grade', 'JuryAssignment', 'Deliberation',
    'DeliberationDecision', 'OfficialDocument', 'OfficialDocumentPdf', 'AuditLog',
  ])
  const indexes = [
    'Deliberation_program_level_session_unique',
    'Deliberation_legacy_department_session_unique',
  ]
  const db = new PrismaClient()
  try {
    const [columns, validIndexes] = await Promise.all([
      db.$queryRaw`
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = current_schema()
      `,
      db.$queryRaw`
        SELECT i.relname AS name
        FROM pg_catalog.pg_index x
        JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
        JOIN pg_catalog.pg_class t ON t.oid = x.indrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = current_schema() AND t.relname = 'Deliberation'
          AND x.indisunique AND x.indisvalid
      `,
    ])
    const existing = new Set(columns.map(row => row.table_name + '.' + row.column_name))
    const expected = Prisma.dmmf.datamodel.models.filter(model => models.has(model.name))
      .flatMap(model => model.fields.filter(field => field.kind !== 'object')
        .map(field => (model.dbName || model.name) + '.' + (field.dbName || field.name)))
    if (!expected.length) throw new Error('Generated Prisma schema metadata is unavailable.')
    const names = new Set(validIndexes.map(row => row.name))
    const missing = [...expected.filter(column => !existing.has(column)), ...indexes.filter(name => !names.has(name))]
    if (names.has('Deliberation_department_session_unique')) missing.push('legacy department-only index must be retired')
    if (missing.length) throw new Error('Database schema is not ready (no changes applied): ' + missing.join(', '))
    console.log('Academic publication schema verified in read-only mode.')
  } finally {
    await db.$disconnect()
  }
}

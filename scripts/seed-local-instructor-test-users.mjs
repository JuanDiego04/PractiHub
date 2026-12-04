import { createClient } from '@supabase/supabase-js'

const localHosts = new Set(['localhost', '127.0.0.1', '::1'])
const password = process.env.LOCAL_TEST_USER_PASSWORD
const supabaseUrl = process.env.SUPABASE_URL
const anonKey = process.env.SUPABASE_ANON_KEY
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

if (!supabaseUrl || !anonKey || !serviceRoleKey || !password) {
  throw new Error(
    'Define SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY y LOCAL_TEST_USER_PASSWORD para el entorno local.',
  )
}

const parsedUrl = new URL(supabaseUrl)
if (parsedUrl.protocol !== 'http:' || !localHosts.has(parsedUrl.hostname)) {
  throw new Error('Por seguridad, este script solo funciona con una URL HTTP de Supabase local (localhost/127.0.0.1).')
}

if (password.length < 12) {
  throw new Error('LOCAL_TEST_USER_PASSWORD debe tener al menos 12 caracteres.')
}

const clientOptions = {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
}

const adminClient = createClient(supabaseUrl, serviceRoleKey, clientOptions)
const instructorClient = createClient(supabaseUrl, anonKey, clientOptions)

const accounts = [
  {
    email: 'qa.instructor@example.com',
    name: 'Instructor de prueba local',
    phone: '3000000001',
    role: 'instructor',
    center: 'Centro de formación local',
    companyName: null,
    metadata: {
      account_type: 'instructor',
      nombre: 'Instructor de prueba local',
      telefono: '3000000001',
      centro_formacion: 'Centro de formación local',
    },
  },
  {
    email: 'qa.aprendiz.registrado@example.com',
    name: 'Aprendiz de prueba con empresa registrada',
    phone: '3000000002',
    role: 'aprendiz',
    center: null,
    companyName: null,
    metadata: {
      account_type: 'aprendiz',
      nombre: 'Aprendiz de prueba con empresa registrada',
      telefono: '3000000002',
    },
  },
  {
    email: 'qa.aprendiz.empresa-libre@example.com',
    name: 'Aprendiz de prueba con empresa libre',
    phone: '3000000003',
    role: 'aprendiz',
    center: null,
    companyName: null,
    metadata: {
      account_type: 'aprendiz',
      nombre: 'Aprendiz de prueba con empresa libre',
      telefono: '3000000003',
    },
  },
  {
    email: 'qa.empresa@example.com',
    name: 'Empresa de prueba local',
    phone: '3000000004',
    role: 'empresa',
    center: null,
    companyName: 'Empresa de prueba local',
    metadata: {
      account_type: 'empresa',
      nombre: 'Empresa de prueba local',
      telefono: '3000000004',
      nombre_empresa: 'Empresa de prueba local',
    },
  },
]
const testPosition = 'Práctica de prueba local'
const testSupervisor = 'Supervisor de prueba local'
const manualCompanyName = 'Empresa QA ingresada manualmente'
const testStartDate = dateAfterDays(0)
const testEndDate = dateAfterDays(90)

async function findAuthUser(email) {
  for (let page = 1; ; page += 1) {
    const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw new Error(`No se pudo consultar Auth para ${email}: ${error.message}`)

    const user = data.users.find((candidate) => candidate.email?.toLowerCase() === email)
    if (user) return user
    if (data.users.length < 1000) return null
  }
}

async function ensureTestAccount(account) {
  const existingUser = await findAuthUser(account.email)
  const authResult = existingUser
    ? await adminClient.auth.admin.updateUserById(existingUser.id, {
        password,
        email_confirm: true,
        user_metadata: account.metadata,
      })
    : await adminClient.auth.admin.createUser({
        email: account.email,
        password,
        email_confirm: true,
        user_metadata: account.metadata,
      })

  if (authResult.error) {
    throw new Error(`No se pudo preparar ${account.email} en Auth: ${authResult.error.message}`)
  }
  if (!authResult.data.user) {
    throw new Error(`Supabase Auth no devolvió el usuario ${account.email}.`)
  }

  const profile = {
    id: authResult.data.user.id,
    email: account.email,
    nombre: account.name,
    rol: account.role,
    estado_cuenta: 'activo',
    telefono: account.phone,
    documento_identidad: null,
    centro_formacion: account.center,
    nombre_empresa: account.companyName,
    rol_solicitado: null,
  }
  const { data, error } = await adminClient
    .from('perfiles')
    .upsert(profile, { onConflict: 'id' })
    .select('id, email, nombre, rol, estado_cuenta')
    .single()

  if (error) throw new Error(`No se pudo preparar el perfil de ${account.email}: ${error.message}`)

  return { ...data, wasExisting: Boolean(existingUser) }
}

function dateAfterDays(days) {
  const date = new Date()
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

async function assignStudent(student, company, companyId) {
  const { data, error } = await instructorClient.rpc('tutor_assign_student', {
    p_email: ` ${student.email.toUpperCase()} `,
    p_empresa: company,
    p_cargo: testPosition,
    p_fecha_inicio: testStartDate,
    p_fecha_fin: testEndDate,
    p_empresa_id: companyId,
    p_jefe_inmediato: testSupervisor,
  })

  if (error) {
    throw new Error(`Falló la vinculación de ${student.email}: ${error.message}`)
  }

  const result = Array.isArray(data) ? data[0] : null
  if (!result || result.estudiante_id !== student.id) {
    throw new Error(`Supabase no confirmó la vinculación esperada para ${student.email}.`)
  }

  console.log(`Vinculación RPC correcta: ${student.email} (${company}).`)
}

async function assertNoExistingQaAssignments() {
  const { error: profilesError } = await adminClient
    .from('perfiles')
    .select('id, email, rol, estado_cuenta')
    .limit(0)
  if (profilesError) throw new Error(`Ejecuta primero governed_accounts.sql: ${profilesError.message}`)

  const { error: assignmentsError } = await adminClient
    .from('tutor_estudiantes')
    .select('id, tutor_id, estudiante_id, empresa, cargo, fecha_inicio, fecha_fin, estado, empresa_id, jefe_inmediato')
    .limit(0)
  if (assignmentsError) throw new Error(`Ejecuta primero las migraciones del módulo de instructor: ${assignmentsError.message}`)

  const studentEmails = accounts.filter((account) => account.role === 'aprendiz').map((account) => account.email)
  const studentIds = []

  for (const email of studentEmails) {
    const { data, error } = await adminClient
      .from('perfiles')
      .select('id')
      .ilike('email', email)
      .maybeSingle()
    if (error) throw new Error(`No se pudo revisar el perfil QA ${email}: ${error.message}`)
    if (data) studentIds.push(data.id)
  }

  if (studentIds.length === 0) return

  const { data, error } = await adminClient
    .from('tutor_estudiantes')
    .select('id, estudiante_id')
    .in('estudiante_id', studentIds)
  if (error) throw new Error(`No se pudieron revisar asignaciones QA previas: ${error.message}`)
  if (data.length > 0) {
    throw new Error('Las cuentas QA ya tienen asignaciones. No se modificó ni eliminó ningún seguimiento; usa una base local limpia para repetir la prueba.')
  }
}

async function main() {
  await assertNoExistingQaAssignments()

  const profiles = new Map()
  for (const account of accounts) {
    const profile = await ensureTestAccount(account)
    profiles.set(account.email, profile)
    console.log(
      `${profile.wasExisting ? 'Reutilizada' : 'Creada'}: ${profile.email} — ${profile.rol}/${profile.estado_cuenta}.`,
    )
  }

  const { data: sessionData, error: signInError } = await instructorClient.auth.signInWithPassword({
    email: 'qa.instructor@example.com',
    password,
  })
  if (signInError) throw new Error(`No se pudo iniciar sesión como instructor de prueba: ${signInError.message}`)
  if (!sessionData.user) throw new Error('Supabase no devolvió la sesión del instructor de prueba.')

  const instructor = profiles.get('qa.instructor@example.com')
  const registeredCompany = profiles.get('qa.empresa@example.com')
  const registeredCompanyStudent = profiles.get('qa.aprendiz.registrado@example.com')
  const freeCompanyStudent = profiles.get('qa.aprendiz.empresa-libre@example.com')
  const studentIds = [registeredCompanyStudent.id, freeCompanyStudent.id]

  await assignStudent(
    registeredCompanyStudent,
    registeredCompany.nombre,
    registeredCompany.id,
  )
  await assignStudent(
    freeCompanyStudent,
    manualCompanyName,
    null,
  )

  const { data: assignments, error: assignmentError } = await instructorClient
    .from('tutor_estudiantes')
    .select('estudiante_id, empresa, empresa_id, cargo, fecha_inicio, fecha_fin, jefe_inmediato')
    .eq('tutor_id', instructor.id)
    .in('estudiante_id', studentIds)

  if (assignmentError) {
    throw new Error(`No se pudieron verificar las asignaciones creadas: ${assignmentError.message}`)
  }

  const assignmentsByStudent = new Map(assignments.map((assignment) => [assignment.estudiante_id, assignment]))
  const registeredAssignment = assignmentsByStudent.get(registeredCompanyStudent.id)
  const freeCompanyAssignment = assignmentsByStudent.get(freeCompanyStudent.id)

  if (
    assignments.length !== 2 ||
    registeredAssignment?.empresa_id !== registeredCompany.id ||
    registeredAssignment?.empresa !== registeredCompany.nombre ||
    registeredAssignment?.cargo !== testPosition ||
    registeredAssignment?.fecha_inicio !== testStartDate ||
    registeredAssignment?.fecha_fin !== testEndDate ||
    registeredAssignment?.jefe_inmediato !== testSupervisor ||
    freeCompanyAssignment?.empresa_id !== null ||
    freeCompanyAssignment?.empresa !== manualCompanyName ||
    freeCompanyAssignment?.cargo !== testPosition ||
    freeCompanyAssignment?.fecha_inicio !== testStartDate ||
    freeCompanyAssignment?.fecha_fin !== testEndDate ||
    freeCompanyAssignment?.jefe_inmediato !== testSupervisor
  ) {
    throw new Error('Las asignaciones se crearon, pero sus campos no coinciden con los casos de prueba esperados.')
  }

  console.log('Prueba completa: instructor activo, dos aprendices activos y empresa activa quedaron vinculados.')
  console.log('Las cuentas usan la contraseña indicada en LOCAL_TEST_USER_PASSWORD.')
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})

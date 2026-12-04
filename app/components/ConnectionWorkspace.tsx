'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { supabase } from '@/lib/supabase'

const DOCUMENT_BUCKET = 'documentos_conexiones'
const MAX_FILE_SIZE = 10 * 1024 * 1024
const FILE_TYPES: Record<string, string> = {
  'application/pdf': 'PDF',
  'application/msword': 'Word',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
  'application/vnd.ms-excel': 'Excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel',
  'application/vnd.ms-powerpoint': 'PowerPoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint',
  'text/plain': 'texto',
  'text/csv': 'CSV',
  'image/jpeg': 'imagen JPG',
  'image/png': 'imagen PNG',
}

type ConnectionRole = 'instructor' | 'empresa'
type WorkspaceTab = 'mensajes' | 'aprendices'

interface ConnectionWorkspaceProps {
  connection: {
    connection_id: string
    other_profile_id: string
    other_name: string
  }
  role: ConnectionRole
  userId: string
  onBack: () => void
}

interface ConnectionMessage {
  id: string
  sender_id: string
  contenido: string
  archivo_path: string | null
  archivo_nombre: string | null
  created_at: string
  signed_url: string | null
  download_error: string | null
}

interface SharedStudent {
  id: string
  estudiante_id: string
  nombre: string
  email: string
  cargo: string
  fecha_inicio: string | null
  fecha_fin: string | null
  estado: string
  en_comun: boolean
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

function formatFileSize(size: number) {
  return size < 1024 * 1024
    ? `${Math.max(1, Math.round(size / 1024))} KB`
    : `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function safeFileName(name: string) {
  const cleaned = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(-120)

  return cleaned || 'documento'
}

export default function ConnectionWorkspace({
  connection,
  role,
  userId,
  onBack,
}: ConnectionWorkspaceProps) {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('mensajes')
  const [messages, setMessages] = useState<ConnectionMessage[]>([])
  const [students, setStudents] = useState<SharedStudent[]>([])
  const [loading, setLoading] = useState(true)
  const [messageError, setMessageError] = useState('')
  const [studentError, setStudentError] = useState('')
  const [notice, setNotice] = useState('')
  const [comment, setComment] = useState('')
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [sending, setSending] = useState(false)
  const [refreshingMessages, setRefreshingMessages] = useState(false)
  const [studentEmail, setStudentEmail] = useState('')
  const [studentPosition, setStudentPosition] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [supervisor, setSupervisor] = useState('')
  const [linkingStudent, setLinkingStudent] = useState(false)
  const [confirmingStudentId, setConfirmingStudentId] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const fetchMessages = useCallback(async () => {
    const { data, error } = await supabase
      .from('conexiones_mensajes')
      .select('id, sender_id, contenido, archivo_path, archivo_nombre, created_at')
      .eq('connection_id', connection.connection_id)
      .order('created_at', { ascending: true })

    if (error) {
      throw new Error(`No se pudieron cargar los comentarios y documentos: ${error.message}`)
    }

    const rows = (data ?? []) as Omit<ConnectionMessage, 'signed_url' | 'download_error'>[]
    return Promise.all(rows.map(async (message) => {
      if (!message.archivo_path) return { ...message, signed_url: null, download_error: null }

      const { data: signedFile, error: signedUrlError } = await supabase.storage
        .from(DOCUMENT_BUCKET)
        .createSignedUrl(message.archivo_path, 3600)

      if (signedUrlError) {
        return {
          ...message,
          signed_url: null,
          download_error: signedUrlError.message,
        }
      }

      return { ...message, signed_url: signedFile.signedUrl, download_error: null }
    }))
  }, [connection.connection_id])

  const fetchStudents = useCallback(async () => {
    const { data, error } = await supabase.rpc('list_instructor_company_students', {
      p_connection_id: connection.connection_id,
    })

    if (error) {
      throw new Error(`No se pudieron cargar los aprendices de esta conexión: ${error.message}`)
    }

    return (data ?? []) as SharedStudent[]
  }, [connection.connection_id])

  const loadWorkspace = useCallback(async (showLoading = false) => {
    if (showLoading) setLoading(true)

    const [messagesResult, studentsResult] = await Promise.allSettled([
      fetchMessages(),
      fetchStudents(),
    ])

    if (messagesResult.status === 'fulfilled') {
      setMessages(messagesResult.value)
      setMessageError('')
    } else {
      setMessageError(messagesResult.reason instanceof Error
        ? messagesResult.reason.message
        : 'No se pudieron cargar los comentarios y documentos.')
    }

    if (studentsResult.status === 'fulfilled') {
      setStudents(studentsResult.value)
      setStudentError('')
    } else {
      setStudentError(studentsResult.reason instanceof Error
        ? studentsResult.reason.message
        : 'No se pudieron cargar los aprendices vinculados.')
    }

    setLoading(false)
  }, [fetchMessages, fetchStudents])

  useEffect(() => {
    // Load the selected connection after it mounts.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadWorkspace()
  }, [loadWorkspace])

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmedComment = comment.trim()

    if (!trimmedComment && !selectedFile) {
      setMessageError('Escribe un comentario o adjunta un documento.')
      return
    }
    if (trimmedComment.length > 2000) {
      setMessageError('El comentario no puede superar los 2000 caracteres.')
      return
    }
    if (selectedFile && !FILE_TYPES[selectedFile.type]) {
      setMessageError('El formato no está permitido. Adjunta PDF, Word, Excel, PowerPoint, CSV, TXT, JPG o PNG.')
      return
    }
    if (selectedFile && selectedFile.size > MAX_FILE_SIZE) {
      setMessageError('El archivo supera el límite de 10 MB.')
      return
    }
    if (selectedFile && selectedFile.size === 0) {
      setMessageError('El archivo está vacío; selecciona otro documento.')
      return
    }

    setSending(true)
    setMessageError('')
    setNotice('')
    let uploadedPath: string | null = null
    let messageSaved = false

    try {
      if (selectedFile) {
        const path = `${connection.connection_id}/${userId}/${crypto.randomUUID()}-${safeFileName(selectedFile.name)}`
        const { error: uploadError } = await supabase.storage
          .from(DOCUMENT_BUCKET)
          .upload(path, selectedFile, { contentType: selectedFile.type, upsert: false })

        if (uploadError) throw new Error(`No se pudo subir el documento: ${uploadError.message}`)
        uploadedPath = path
      }

      const { error: insertError } = await supabase.from('conexiones_mensajes').insert({
        connection_id: connection.connection_id,
        sender_id: userId,
        contenido: trimmedComment,
        archivo_path: uploadedPath,
        archivo_nombre: selectedFile?.name ?? null,
        archivo_mime: selectedFile?.type ?? null,
        archivo_tamano: selectedFile?.size ?? null,
      })

      if (insertError) throw new Error(`No se pudo enviar el comentario: ${insertError.message}`)
      messageSaved = true
      setComment('')
      setSelectedFile(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
      setNotice('Comentario enviado.')
    } catch (sendError) {
      let errorMessage = sendError instanceof Error
        ? sendError.message
        : 'No se pudo enviar el comentario.'

      if (uploadedPath && !messageSaved) {
        const { data: savedMessage, error: verifyError } = await supabase
          .from('conexiones_mensajes')
          .select('id')
          .eq('connection_id', connection.connection_id)
          .eq('archivo_path', uploadedPath)
          .maybeSingle()

        if (verifyError) {
          errorMessage += ` No se pudo comprobar si el comentario se guardó; el archivo se conservó. ${verifyError.message}`
        } else if (savedMessage) {
          messageSaved = true
          setComment('')
          setSelectedFile(null)
          if (fileInputRef.current) fileInputRef.current.value = ''
          setNotice('Comentario enviado.')
        } else {
          const { error: cleanupError } = await supabase.storage
            .from(DOCUMENT_BUCKET)
            .remove([uploadedPath])
          if (cleanupError) {
            errorMessage += ` No se pudo limpiar el archivo que quedó pendiente: ${cleanupError.message}`
          }
        }
      }

      if (!messageSaved) setMessageError(errorMessage)
    } finally {
      setSending(false)
    }

    if (messageSaved) {
      try {
        setMessages(await fetchMessages())
      } catch (refreshError) {
        setMessageError(refreshError instanceof Error
          ? `El comentario se envió, pero no se pudo actualizar la lista: ${refreshError.message}`
          : 'El comentario se envió, pero no se pudo actualizar la lista.')
      }
    }
  }

  async function refreshMessages() {
    setRefreshingMessages(true)
    setMessageError('')
    try {
      setMessages(await fetchMessages())
    } catch (refreshError) {
      setMessageError(refreshError instanceof Error
        ? refreshError.message
        : 'No se pudieron actualizar los comentarios.')
    } finally {
      setRefreshingMessages(false)
    }
  }

  async function linkStudent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLinkingStudent(true)
    setStudentError('')
    setNotice('')

    try {
      const { data, error } = await supabase.rpc('link_instructor_company_student', {
        p_connection_id: connection.connection_id,
        p_student_email: studentEmail.trim(),
        p_position: studentPosition.trim(),
        p_start_date: startDate || null,
        p_end_date: endDate || null,
        p_supervisor: supervisor.trim() || null,
      })

      if (error) {
        throw new Error(`No se pudo vincular el aprendiz: ${error.message}. Verifica que la migración de conexiones esté actualizada en Supabase.`)
      }

      if (!data?.length) throw new Error('La vinculación no devolvió un aprendiz.')

      setStudentEmail('')
      setStudentPosition('')
      setStartDate('')
      setEndDate('')
      setSupervisor('')
      setNotice('Aprendiz vinculado. La empresa ya puede ver este seguimiento.')

      try {
        setStudents(await fetchStudents())
      } catch (refreshError) {
        setStudentError(refreshError instanceof Error
          ? `El aprendiz quedó vinculado, pero no se pudo actualizar la lista: ${refreshError.message}`
          : 'El aprendiz quedó vinculado, pero no se pudo actualizar la lista.')
      }
    } catch (linkError) {
      setStudentError(linkError instanceof Error ? linkError.message : 'No se pudo vincular el aprendiz.')
    } finally {
      setLinkingStudent(false)
    }
  }

  async function confirmStudent(student: SharedStudent) {
    setConfirmingStudentId(student.id)
    setStudentError('')
    setNotice('')

    try {
      const { error } = await supabase.rpc('confirm_instructor_company_student', {
        p_connection_id: connection.connection_id,
        p_assignment_id: student.id,
      })

      if (error) throw new Error(`No se pudo confirmar el aprendiz: ${error.message}`)

      setNotice(`${student.nombre} ahora aparece como aprendiz en común.`)
      setStudents(await fetchStudents())
    } catch (confirmError) {
      setStudentError(confirmError instanceof Error
        ? confirmError.message
        : 'No se pudo confirmar el aprendiz.')
    } finally {
      setConfirmingStudentId(null)
    }
  }

  return (
    <section className="rounded-2xl border border-slate-700 bg-slate-800 p-5 sm:p-6">
      <button
        type="button"
        onClick={onBack}
        className="mb-5 text-sm font-semibold text-emerald-300 underline underline-offset-4 hover:text-emerald-200"
      >
        Volver a conexiones
      </button>

      {notice && (
        <p role="status" className="mb-5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200">
          {notice}
        </p>
      )}
      {loading ? (
        <p className="rounded-xl bg-slate-900 p-6 text-center text-sm text-slate-400">Cargando colaboración...</p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(17rem,0.85fr)_minmax(0,1.5fr)]">
          <div className="space-y-5">
            <div className="rounded-xl border border-slate-700 bg-slate-900 p-5">
              <p className="text-sm font-semibold text-emerald-300">ESPACIO DE COLABORACIÓN</p>
              <h2 className="mt-2 text-2xl font-bold text-white">{connection.other_name}</h2>
              <p className="mt-1 text-sm text-slate-400">
                Comparte comentarios y documentos, y consulta el seguimiento del aprendiz en común.
              </p>
            </div>

            <div role="tablist" aria-label="Colaboración" className="flex flex-wrap gap-2">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'mensajes'}
                onClick={() => setActiveTab('mensajes')}
                className={`rounded-lg px-4 py-2.5 text-sm font-semibold ${
                  activeTab === 'mensajes' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-900 text-slate-300 hover:bg-slate-700'
                }`}
              >
                Enviar comentario o documento
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'aprendices'}
                onClick={() => setActiveTab('aprendices')}
                className={`rounded-lg px-4 py-2.5 text-sm font-semibold ${
                  activeTab === 'aprendices' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-900 text-slate-300 hover:bg-slate-700'
                }`}
              >
                Aprendices en común ({students.filter((student) => student.en_comun).length})
              </button>
            </div>

            {activeTab === 'mensajes' ? (
              <div className="rounded-xl border border-slate-700 bg-slate-900 p-4 sm:p-5">
                <h3 className="mb-4 font-semibold text-white">Nuevo comentario o documento</h3>
                <form onSubmit={(event) => void sendMessage(event)} className="space-y-4">
                  <label className="block text-sm font-medium text-slate-300">
                    Comentario
                    <textarea
                      rows={4}
                      maxLength={2000}
                      value={comment}
                      onChange={(event) => setComment(event.target.value)}
                      placeholder="Escribe un comentario para la otra parte..."
                      className="mt-2 w-full resize-y rounded-lg border border-slate-700 bg-slate-800 px-3 py-2.5 text-white outline-none placeholder:text-slate-500 focus:border-emerald-400"
                    />
                    <span className="mt-1 block text-right text-xs text-slate-500">{comment.length}/2000</span>
                  </label>

                  <label className="block text-sm font-medium text-slate-300">
                    Adjuntar documento (opcional, máximo 10 MB)
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.jpg,.jpeg,.png"
                      onChange={(event) => setSelectedFile(event.target.files?.[0] ?? null)}
                      className="mt-2 block w-full text-sm text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-700 file:px-3 file:py-2 file:font-semibold file:text-white hover:file:bg-slate-600"
                    />
                  </label>
                  {selectedFile && (
                    <p className="text-xs text-slate-400">
                      {selectedFile.name} · {formatFileSize(selectedFile.size)} · {FILE_TYPES[selectedFile.type] ?? selectedFile.type}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={sending}
                    className="min-h-11 rounded-lg bg-emerald-400 px-5 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-300 disabled:cursor-wait disabled:opacity-60"
                  >
                    {sending ? 'Enviando...' : 'Enviar'}
                  </button>
                </form>
              </div>
            ) : (
              <div className="space-y-5">
                {studentError && (
                  <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
                    {studentError}
                  </p>
                )}
                <section className="rounded-xl border border-slate-700 bg-slate-900 p-4 sm:p-5">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-lg font-semibold text-white">
                      Aprendices en común ({students.filter((student) => student.en_comun).length})
                    </h3>
                    <button
                      type="button"
                      onClick={() => void loadWorkspace(true)}
                      className="text-sm font-medium text-emerald-300 underline underline-offset-4 hover:text-emerald-200"
                    >
                      Actualizar lista
                    </button>
                  </div>
                  {students.some((student) => student.en_comun) ? (
                    <div className="space-y-3">
                      {students.filter((student) => student.en_comun).map((student) => (
                        <article key={student.id} className="rounded-lg border border-slate-700 bg-slate-800 p-4">
                          <h4 className="font-semibold text-white">{student.nombre}</h4>
                          <a href={`mailto:${student.email}`} className="mt-1 inline-block text-sm text-emerald-300 underline underline-offset-4">
                            {student.email}
                          </a>
                          <p className="mt-3 text-sm text-slate-300">{student.cargo}</p>
                          <p className="mt-1 text-xs text-slate-500">
                            {student.fecha_inicio || 'Sin fecha de inicio'} – {student.fecha_fin || 'Sin fecha de finalización'}
                          </p>
                          <span className="mt-3 inline-block rounded-full bg-emerald-400/10 px-3 py-1 text-xs font-medium text-emerald-300">
                            {student.estado === 'en_curso' ? 'En seguimiento' : student.estado}
                          </span>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <p className="rounded-lg border border-dashed border-slate-700 px-4 py-6 text-center text-sm text-slate-400">
                      Todavía no hay aprendices vinculados a ambas partes de esta conexión.
                    </p>
                  )}
                </section>

                {students.some((student) => !student.en_comun) && (
                  <section className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 sm:p-5">
                    <h3 className="text-lg font-semibold text-white">Aprendices pendientes de confirmación</h3>
                    <p className="mt-1 text-sm text-slate-400">
                      Estos aprendices ya están registrados por la empresa. Confirma para agregarlos al seguimiento compartido.
                    </p>
                    <div className="mt-4 space-y-3">
                      {students.filter((student) => !student.en_comun).map((student) => (
                        <article key={student.id} className="rounded-lg border border-slate-700 bg-slate-900 p-4">
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                            <div>
                              <h4 className="font-semibold text-white">{student.nombre}</h4>
                              <p className="mt-1 text-sm text-slate-400">{student.email}</p>
                              <p className="mt-2 text-sm text-slate-300">{student.cargo}</p>
                            </div>
                            {role === 'instructor' ? (
                              <button
                                type="button"
                                disabled={confirmingStudentId === student.id}
                                onClick={() => void confirmStudent(student)}
                                className="min-h-10 shrink-0 rounded-lg bg-emerald-400 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-300 disabled:cursor-wait disabled:opacity-60"
                              >
                                {confirmingStudentId === student.id ? 'Confirmando...' : 'Confirmar vínculo'}
                              </button>
                            ) : (
                              <span className="shrink-0 text-sm text-amber-200">Pendiente del instructor</span>
                            )}
                          </div>
                        </article>
                      ))}
                    </div>
                  </section>
                )}

                {role === 'instructor' ? (
                  <form onSubmit={(event) => void linkStudent(event)} className="rounded-xl border border-slate-700 bg-slate-900 p-4 sm:p-5">
                    <h3 className="text-lg font-semibold text-white">Agregar otro aprendiz al seguimiento</h3>
                    <p className="mt-1 text-sm text-slate-400">
                      Usa este formulario si la empresa todavía no ha registrado al aprendiz.
                    </p>
                    <div className="mt-4 grid gap-4">
                      <label className="text-sm font-medium text-slate-300">
                        Correo del aprendiz
                        <input
                          type="email"
                          required
                          value={studentEmail}
                          onChange={(event) => setStudentEmail(event.target.value)}
                          className="mt-2 min-h-11 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white outline-none focus:border-emerald-400"
                        />
                      </label>
                      <label className="text-sm font-medium text-slate-300">
                        Cargo o área de práctica
                        <input
                          required
                          maxLength={120}
                          value={studentPosition}
                          onChange={(event) => setStudentPosition(event.target.value)}
                          className="mt-2 min-h-11 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white outline-none focus:border-emerald-400"
                        />
                      </label>
                      <label className="text-sm font-medium text-slate-300">
                        Fecha de inicio (opcional)
                        <input
                          type="date"
                          value={startDate}
                          onChange={(event) => setStartDate(event.target.value)}
                          className="mt-2 min-h-11 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white outline-none focus:border-emerald-400"
                        />
                      </label>
                      <label className="text-sm font-medium text-slate-300">
                        Fecha de finalización (opcional)
                        <input
                          type="date"
                          min={startDate || undefined}
                          value={endDate}
                          onChange={(event) => setEndDate(event.target.value)}
                          className="mt-2 min-h-11 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white outline-none focus:border-emerald-400"
                        />
                      </label>
                      <label className="text-sm font-medium text-slate-300">
                        Supervisor empresarial (opcional)
                        <input
                          maxLength={120}
                          value={supervisor}
                          onChange={(event) => setSupervisor(event.target.value)}
                          className="mt-2 min-h-11 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white outline-none focus:border-emerald-400"
                        />
                      </label>
                    </div>
                    <button
                      type="submit"
                      disabled={linkingStudent}
                      className="mt-4 min-h-11 rounded-lg bg-emerald-400 px-5 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-300 disabled:cursor-wait disabled:opacity-60"
                    >
                      {linkingStudent ? 'Vinculando...' : 'Vincular aprendiz'}
                    </button>
                  </form>
                ) : (
                  <p className="rounded-xl border border-slate-700 bg-slate-900 p-4 text-sm text-slate-300">
                    Los nuevos aprendices se agregan desde la cuenta del instructor o al registrar la práctica desde la cuenta de empresa.
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="min-w-0 rounded-xl border border-slate-700 bg-slate-900 p-4 sm:p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold text-white">Comentarios y documentos recibidos</h3>
                <p className="mt-1 text-sm text-slate-400">Historial compartido con {connection.other_name}</p>
              </div>
              <button
                type="button"
                disabled={refreshingMessages}
                onClick={() => void refreshMessages()}
                className="text-sm font-medium text-emerald-300 underline underline-offset-4 hover:text-emerald-200 disabled:opacity-60"
              >
                {refreshingMessages ? 'Actualizando...' : 'Actualizar'}
              </button>
            </div>
            {messageError && (
              <p role="alert" className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
                {messageError}
              </p>
            )}
            <div className="max-h-[42rem] space-y-3 overflow-y-auto" aria-live="polite">
              {messages.length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-700 px-4 py-8 text-center text-sm text-slate-400">
                  Todavía no hay comentarios ni documentos. Inicia la conversación.
                </p>
              ) : messages.map((message) => (
                <article key={message.id} className="rounded-lg border border-slate-700 bg-slate-800 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-white">
                      {message.sender_id === userId ? 'Tú' : connection.other_name}
                    </p>
                    <time className="text-xs text-slate-500" dateTime={message.created_at}>
                      {formatDate(message.created_at)}
                    </time>
                  </div>
                  {message.contenido && (
                    <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-slate-300">
                      {message.contenido}
                    </p>
                  )}
                  {message.archivo_path && message.archivo_nombre && message.signed_url && (
                    <a
                      href={message.signed_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      download={message.archivo_nombre}
                      className="mt-3 inline-flex max-w-full items-center gap-2 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-sm font-medium text-emerald-200 underline underline-offset-4"
                    >
                      <span className="truncate">{message.archivo_nombre}</span>
                    </a>
                  )}
                  {message.archivo_path && !message.signed_url && (
                    <p role="alert" className="mt-3 text-sm text-rose-300">
                      No se pudo preparar la descarga de {message.archivo_nombre}: {message.download_error ?? 'enlace no disponible'}.
                    </p>
                  )}
                </article>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

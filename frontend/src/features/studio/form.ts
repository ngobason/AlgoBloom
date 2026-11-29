import type { GenerateProblemRequest } from './types.ts'

export interface StudioFields {
  tags: string[]
  difficulty: string
  target_student_id: string
  time_limit_ms: string
  memory_limit_mb: string
}
export type StudioErrors = Partial<Record<keyof StudioFields, string>>
export const isStudentId = (value: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)

export function validateStudioForm(fields: StudioFields, allowedSlugs: string[]): { errors: StudioErrors; request?: GenerateProblemRequest } {
  const errors: StudioErrors = {}
  if (fields.tags.length < 1 || fields.tags.length > 4 || new Set(fields.tags).size !== fields.tags.length) errors.tags = 'Chọn từ 1 đến 4 tag khác nhau.'
  else if (fields.tags.some((slug) => !allowedSlugs.includes(slug))) errors.tags = 'Tag đã chọn không còn trong danh mục. Vui lòng chọn lại.'
  const request: GenerateProblemRequest = { tags: [...fields.tags], difficulty: Number(fields.difficulty) }
  for (const [key, min, max, required] of [
    ['difficulty', 800, 3500, true], ['time_limit_ms', 500, 10000, false], ['memory_limit_mb', 64, 1024, false],
  ] as const) {
    const text = fields[key].trim()
    if (!text && !required) continue
    const value = Number(text)
    if (!text || !Number.isInteger(value) || value < min || value > max) errors[key] = `Nhập số nguyên từ ${min} đến ${max}.`
    else request[key] = value
  }
  const studentId = fields.target_student_id.trim()
  if (studentId) {
    if (!isStudentId(studentId)) errors.target_student_id = 'UUID học sinh không hợp lệ.'
    else request.target_student_id = studentId
  }
  return Object.keys(errors).length ? { errors } : { errors, request }
}

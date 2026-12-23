import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IssueAttachmentComposer } from '../IssueAttachmentComposer'
import { IssueAttachmentList } from '../IssueAttachmentList'
import { getIssueTicketAttachmentUrl, listIssueTicketAttachments, uploadIssueTicketImage } from '@/app/actions/admin-issues'

jest.mock('@/app/actions/admin-issues', () => ({
  uploadIssueTicketImage: jest.fn(),
  listIssueTicketAttachments: jest.fn(),
  getIssueTicketAttachmentUrl: jest.fn(),
}))

describe('IssueAttachmentComposer', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    global.URL.createObjectURL = jest.fn(() => 'blob:image-preview')
    global.URL.revokeObjectURL = jest.fn()
    ;(listIssueTicketAttachments as jest.Mock).mockResolvedValue({ data: [] })
  })

  it('cancelar el selector no inicia una carga y descartar la vista previa libera su URL', () => {
    render(<IssueAttachmentComposer ticketId="ticket" onUploaded={jest.fn()} />)
    const input = screen.getByLabelText('Seleccionar imagen')
    fireEvent.change(input, { target: { files: [] } })
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { files: [new File(['x'], 'foto.png')] } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:image-preview')
    expect(uploadIssueTicketImage).not.toHaveBeenCalled()
  })

  it('muestra al jugador el error y no confirma una carga denegada', async () => {
    const done = jest.fn()
    ;(uploadIssueTicketImage as jest.Mock).mockResolvedValueOnce({ error: 'Acceso denegado' })
    render(<IssueAttachmentComposer ticketId="ticket" onUploaded={done} />)
    fireEvent.change(screen.getByLabelText('Seleccionar imagen'), { target: { files: [new File(['x'], 'foto.png')] } })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Prueba' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar imagen' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Acceso denegado')
    expect(done).not.toHaveBeenCalled()
  })

  it('permite reintentar la misma imagen después de una interrupción de red', async () => {
    const done = jest.fn()
    ;(uploadIssueTicketImage as jest.Mock).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ error: null })
    render(<IssueAttachmentComposer ticketId="ticket" onUploaded={done} />)
    fireEvent.change(screen.getByLabelText('Seleccionar imagen'), { target: { files: [new File(['x'], 'foto.png')] } })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Fallo al entrar' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar imagen' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo enviar la imagen')
    expect(done).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox')).toHaveValue('Fallo al entrar')
    fireEvent.click(screen.getByRole('button', { name: 'Enviar imagen' }))
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:image-preview')
  })

  it('solo prepara la imagen al seleccionarla sin subirla', () => {
    render(<IssueAttachmentComposer ticketId="ticket-1" onUploaded={jest.fn()} />)
    fireEvent.change(screen.getByLabelText('Seleccionar imagen'), { target: { files: [new File(['img'], 'prueba.png', { type: 'image/png' })] } })
    expect(screen.getByText('prueba.png')).toBeInTheDocument()
    expect(screen.getByLabelText('Describe qué muestra esta imagen')).toBeInTheDocument()
    expect(uploadIssueTicketImage).not.toHaveBeenCalled()
  })

  it('sube únicamente al confirmar una descripción', async () => {
    const onUploaded = jest.fn()
    ;(uploadIssueTicketImage as jest.Mock).mockResolvedValue({ data: { id: 'attachment-1', file_name: 'prueba.png' } })
    render(<IssueAttachmentComposer ticketId="ticket-1" onUploaded={onUploaded} />)
    fireEvent.change(screen.getByLabelText('Seleccionar imagen'), { target: { files: [new File(['img'], 'prueba.png', { type: 'image/png' })] } })
    fireEvent.change(screen.getByLabelText('Describe qué muestra esta imagen'), { target: { value: 'Comprobante de pago' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar imagen' }))
    await waitFor(() => expect(uploadIssueTicketImage).toHaveBeenCalled())
    expect(onUploaded).toHaveBeenCalledTimes(1)
  })

  it('muestra el error del servidor y permite cancelar sin subir', async () => {
    ;(uploadIssueTicketImage as jest.Mock).mockResolvedValue({ error: 'La imagen supera el límite' })
    render(<IssueAttachmentComposer ticketId="ticket-1" onUploaded={jest.fn()} tone="admin" />)

    fireEvent.change(screen.getByLabelText('Seleccionar imagen'), { target: { files: [new File(['img'], 'prueba.png', { type: 'image/png' })] } })
    fireEvent.change(screen.getByLabelText('Describe qué muestra esta imagen'), { target: { value: 'Comprobante' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar imagen' }))

    expect(await screen.findByText('La imagen supera el límite')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.getByLabelText('Seleccionar imagen')).toBeInTheDocument()
    expect(screen.queryByText('La imagen supera el límite')).not.toBeInTheDocument()
  })

  it('no firma imágenes de una consulta anulada ni de un ticket distinto', async () => {
    const list = Promise.withResolvers<unknown>()
    ;(listIssueTicketAttachments as jest.Mock).mockReturnValueOnce(list.promise)
      .mockResolvedValueOnce({ data: [{ id: 'otro', ticket_id: 'a', file_name: 'privado.png' }] })
    const { rerender } = render(<IssueAttachmentList ticketId="a" />)
    rerender(<IssueAttachmentList ticketId="b" />)
    await act(async () => list.resolve({ data: [{ id: 'a', ticket_id: 'a' }] }))
    expect(getIssueTicketAttachmentUrl).not.toHaveBeenCalled()
    expect(screen.queryByText('privado.png')).toBeNull()
  })

  it('un fallo de red al cargar la lista deja el caso sin imágenes', async () => {
    ;(listIssueTicketAttachments as jest.Mock).mockRejectedValueOnce(new Error('red caída'))
    await act(async () => { render(<IssueAttachmentList ticketId="fallido" />) })
    expect(getIssueTicketAttachmentUrl).not.toHaveBeenCalled()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('no revela imágenes de otro caso si la URL llega después del cambio de ticket', async () => {
    const url = Promise.withResolvers<{ data: string }>()
    ;(listIssueTicketAttachments as jest.Mock)
      .mockResolvedValueOnce({ data: [{ id: 'a', ticket_id: 'a', description: 'Imagen A', file_name: 'a.png' }] })
      .mockResolvedValueOnce({ data: [{ id: 'b', ticket_id: 'b', description: 'Imagen B', file_name: 'b.png' }] })
      .mockResolvedValueOnce({ error: 'denegado' })
    ;(getIssueTicketAttachmentUrl as jest.Mock).mockReturnValueOnce(url.promise)
      .mockResolvedValueOnce({ data: 'https://ejemplo.test/b' })
    const { rerender } = render(<IssueAttachmentList ticketId="a" />)
    await waitFor(() => expect(getIssueTicketAttachmentUrl).toHaveBeenCalledWith('a'))
    rerender(<IssueAttachmentList ticketId="b" />)
    expect(await screen.findByRole('img', { name: 'Imagen B' })).toHaveAttribute('src', 'https://ejemplo.test/b')
    await act(async () => url.resolve({ data: 'https://ejemplo.test/a' }))
    expect(screen.queryByText('a.png')).toBeNull()
    expect(screen.getByText('b.png')).toBeVisible()
    rerender(<IssueAttachmentList ticketId="denegado" />)
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('muestra adjuntos disponibles y conserva un fallback seguro sin URL firmada', async () => {
    ;(listIssueTicketAttachments as jest.Mock).mockResolvedValue({ data: [
      { id: 'attachment-1', ticket_id: 'ticket-1', file_name: 'comprobante.png', description: 'Comprobante', mime_type: 'image/png', size_bytes: 10, uploaded_by: 'user-1', created_at: '2026-07-16T10:00:00.000Z' },
    ] })
    ;(getIssueTicketAttachmentUrl as jest.Mock).mockResolvedValue({ error: 'No fue posible abrir la imagen' })

    render(<IssueAttachmentList ticketId="ticket-1" />)

    expect(await screen.findByText('comprobante.png')).toBeInTheDocument()
    expect(screen.getByText('Comprobante')).toBeInTheDocument()
    expect(screen.getByLabelText('Abrir imagen comprobante.png ampliada')).not.toHaveAttribute('href')
  })
})

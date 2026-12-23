'use client';
import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import type { Socket } from 'socket.io-client';
import { Send, MessageSquare, Clock, CheckCircle2, ChevronLeft, ChevronRight, PlusCircle, Lock, Paperclip, AlertTriangle } from 'lucide-react';
import { PlayerSheet } from '@/components/player/PlayerSheet';
import { Reference } from '@/components/player/Reference';
import { v4 as uuidv4 } from 'uuid';
import {
  createSupportTicket,
  createSupportIssue,
  appendSupportMessage,
  closeSupportTicket,
  listUserTickets,
  getSupportTicket,
  getSupportTicketHistory,
  getSupportAttachmentUrl,
  uploadSupportAttachment,
  type SupportAttachment,
  type SupportTicketStatus,
  type SupportIssueCategory,
} from '@/app/actions/support';
import { getPlayerIssueMessages, listPlayerIssueTickets, type AdminIssueTicket, type IssueTicketMessage } from '@/app/actions/admin-issues';
import { closeIssueTicket } from '@/app/actions/admin-issues';
import { IssueAttachmentComposer } from '@/components/IssueAttachmentComposer';
import { IssueAttachmentList } from '@/components/IssueAttachmentList';
import { BetaVoicePlayer } from '@/components/beta-voice-player'
import { reportUnconfirmed } from '@/lib/beta-report';
import { useSupportSocket } from './use-support-socket';

interface SupportChatProps {
  userId: string;
  adminId?: string;
  isAdmin?: boolean;
  embedded?: boolean;
  ticketId?: string;
}

interface ChatMessage {
  id: string;
  sender: string;
  text: string;
  time: string;
  ticketId: string;
}

function mergeById<T extends { id: string }>(current: T[], incoming: T[]) {
  return [...new Map([...current, ...incoming].map(item => [item.id, item])).values()];
}

// En una misma consulta una respuesta tardía no puede deshacer la atención ni el cierre.
function advanceStatus(current: SupportTicketStatus | null, next: SupportTicketStatus) {
  if (current === 'finalized' || (current === 'attended' && next === 'pending')) return current;
  return next;
}

interface TicketListItem {
  id: string;
  title: string;
  date: string;
  status: SupportTicketStatus;
  lastMessage?: string;
}

const suggestionPrefix = '[Sugerencia de Beta 1] ';

const issueCategoryOptions: ReadonlyArray<{ value: SupportIssueCategory; label: string; description: string }> = [
  { value: 'deposit_missing', label: 'Recarga de fichas', description: 'Un problema con tu recarga gratuita de la beta.' },
  { value: 'transfer_missing', label: 'Envío de fichas', description: 'Un problema con las fichas que enviaste o recibiste.' },
  { value: 'table_error', label: 'Error en mesa o partida', description: 'Una incidencia durante el juego.' },
  { value: 'beta_bug', label: 'Sugerencia', description: 'Propón una mejora para la plataforma.' },
  { value: 'other', label: 'Otro problema', description: 'Cuéntanos qué ocurrió.' },
];

export function SupportChat(props: SupportChatProps) {
  // Los borradores, las ventanas pendientes y los mensajes pertenecen a una sola consulta.
  const scope = JSON.stringify([props.userId, props.adminId, props.isAdmin, props.ticketId]);
  return <SupportConversation key={scope} {...props} />;
}

function SupportConversation({ userId, adminId, isAdmin = false, embedded = false, ticketId: initialTicketId }: SupportChatProps) {
  const [isOpen, setIsOpen] = useState(embedded);
  const [view, setView] = useState<'list' | 'chat' | 'issue' | 'issues'>(isAdmin || initialTicketId ? 'chat' : 'list');
  const [activeTicketId, setActiveTicketId] = useState<string | null>(initialTicketId || null);
  const [ticketStatus, setTicketStatus] = useState<SupportTicketStatus | null>(null);
  const [connectionVersion, setConnectionVersion] = useState(0);
  const [chatReference, setChatReference] = useState<{ id: string; code: string }>();
  const [tickets, setTickets] = useState<TicketListItem[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [attachments, setAttachments] = useState<SupportAttachment[]>([]);
  const [openingAttachmentId, setOpeningAttachmentId] = useState<string | null>(null);
  const [fallback, setFallback] = useState<{ url: string; name: string } | null>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const draftTicket = useRef(!initialTicketId && !isAdmin);
  const conversation = useRef(0);
  const pendingOpen = useRef<{ popup: Window | null } | null>(null);

  useLayoutEffect(() => {
    setOpeningAttachmentId(null);
    setFallback(null);
    return () => {
      const request = pendingOpen.current;
      pendingOpen.current = null;
      request?.popup?.close();
    };
  }, [activeTicketId, isOpen, view]);

  const [isClosingTicket, setIsClosingTicket] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isReportingIssue, setIsReportingIssue] = useState(false);
  const [issueCategory, setIssueCategory] = useState<SupportIssueCategory>('deposit_missing');
  const [issueReference, setIssueReference] = useState('');
  const [issueTableReference, setIssueTableReference] = useState('');
  const [issueMessage, setIssueMessage] = useState('');
  const [issueError, setIssueError] = useState<string | null>(null);
  const [issues, setIssues] = useState<AdminIssueTicket[]>([]);
  const [selectedIssue, setSelectedIssue] = useState<AdminIssueTicket | null>(null);
  const [issueMessages, setIssueMessages] = useState<IssueTicketMessage[]>([]);
  const issueView = useRef(0);
  const [attachmentVersion, setAttachmentVersion] = useState(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isFinalized = ticketStatus === 'finalized';
  const chatOpen = useRef(isOpen);
  useEffect(() => { chatOpen.current = isOpen; }, [isOpen]);

  useEffect(() => {
    if (!isOpen || isAdmin || view !== 'issues') return;
    listPlayerIssueTickets().then((result) => { if (result.data) setIssues(result.data); });
  }, [isOpen, isAdmin, view]);

  useEffect(() => {
    if (!selectedIssue) return;
    let cancelled = false;
    getPlayerIssueMessages(selectedIssue.id).then((result) => {
      if (!cancelled && result.data) setIssueMessages(result.data);
    });
    return () => { cancelled = true; };
  }, [selectedIssue, attachmentVersion]);

  // Invalidar también un cierre anterior si se vuelve a abrir el mismo reclamo.
  useLayoutEffect(() => () => { issueView.current++; }, [selectedIssue]);

  useEffect(() => {
    if (embedded) setIsOpen(true);
  }, [embedded, userId]);

  // Load tickets list for player
  useEffect(() => {
    let cancelled = false;
    async function loadTickets() {
      if (!userId || isAdmin) return;
      const result = await listUserTickets().catch(() => null);
      if (!cancelled && result?.data) {
        setTickets(result.data.map(t => ({
          id: t.id,
          title: (t.display_reference ? t.display_reference + ' · ' : '') + (t.last_message_preview || 'Consulta').slice(0, 30) + ((t.last_message_preview?.length || 0) > 30 ? '...' : ''),
          date: new Date(t.created_at).toLocaleDateString(),
          status: t.status,
          lastMessage: t.last_message_preview || undefined,
        })));
      }
    }
    if (isOpen && !isAdmin && view === 'list') loadTickets();
    return () => { cancelled = true; };
  }, [userId, isOpen, view, isAdmin, connectionVersion]);

  // Load message history for active ticket
  useEffect(() => {
    let cancelled = false;
    async function loadHistory() {
      if (!activeTicketId) { setMessages([]); setAttachments([]); setAttachmentError(null); return; }
      const result = await getSupportTicketHistory(activeTicketId).catch(() => null);
      if (!cancelled && result?.data) {
        const history = result.data.messages.map(msg => ({
          id: msg.id,
          sender: isAdmin
            ? (msg.from_admin ? 'Tú' : 'Jugador')
            : (msg.from_admin ? 'Soporte' : 'Tú'),
          text: msg.message,
          time: new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          ticketId: msg.ticket_id,
        }));
        // El historial está ordenado y puede ser anterior a los eventos ya visibles.
        setMessages(current => mergeById(history, current));
        const incoming = result.data.attachments ?? [];
        setAttachments(current => mergeById(current, incoming));
        setAttachmentError(null);
      }
    }
    if (isOpen && (view === 'chat' || (isAdmin && userId))) loadHistory();
    return () => { cancelled = true; };
  }, [userId, isOpen, view, activeTicketId, isAdmin, connectionVersion]);

  // Al regresar de la lista, la fila puede ser anterior a un cierre en vivo.
  useEffect(() => {
    if (!activeTicketId || !isOpen || view !== 'chat') return;
    let cancelled = false;
    void getSupportTicket(activeTicketId).then(({ data }) => {
      if (!cancelled && data?.display_reference) setChatReference({ id: activeTicketId, code: data.display_reference });
      if (!cancelled && data) setTicketStatus(current => advanceStatus(current, data.status));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [activeTicketId, isOpen, view, connectionVersion]);

  useEffect(() => {
    const handleOpenChat = (event: Event) => {
      if (!isAdmin && event instanceof CustomEvent && (event.detail === 'list' || event.detail === 'issues')) {
        setSelectedIssue(null);
        setView(event.detail);
      }
      if (!isAdmin && event instanceof CustomEvent && typeof event.detail?.report === 'string') {
        startNewTicket();
        setInput(event.detail.report.slice(0, 800));
      }
      setIsOpen(true);
    };
    window.addEventListener('open-support-chat', handleOpenChat);
    return () => window.removeEventListener('open-support-chat', handleOpenChat);
  }, [isAdmin]);

  const listen = useCallback((s: Socket) => {
    let cancelled = false;

    // Al reconectar pueden faltar avisos. Refrescar la vista sin perder borradores.
    s.on('connect', () => {
      if (!cancelled && chatOpen.current) setConnectionVersion(previous => previous + 1);
    });

    // New message in current ticket
    s.on('support:message-created', (data: { ticketId: string; message: string; from: 'player' | 'admin'; messageId: string; timestamp: string }) => {
      if (data.ticketId !== activeTicketId) return;
      const senderLabel = data.from === 'admin' ? (isAdmin ? 'Tú' : 'Soporte') : (isAdmin ? 'Usuario' : 'Tú');
      // Skip if the sender is us (optimistically added already)
      if ((data.from === 'admin' && isAdmin) || (data.from === 'player' && !isAdmin)) return;
      const message = {
        id: data.messageId || uuidv4(),
        sender: senderLabel,
        text: data.message,
        time: new Date(data.timestamp || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        ticketId: data.ticketId,
      };
      setMessages(prev => prev.some(item => item.id === message.id) ? prev : [...prev, message]);
      if (!isAdmin && !chatOpen.current) {
        try { const a = new Audio('/sounds/notification.mp3'); a.volume = 0.5; a.play().catch(() => undefined); } catch { /* Audio no disponible. */ }
      }
      window.dispatchEvent(new CustomEvent('support-notification', { detail: data }));
    });

    // Ticket finalized
    s.on('support:ticket-finalized', (data: { ticketId: string; closedByRole: 'player' | 'admin' }) => {
      if (data.ticketId === activeTicketId) setTicketStatus('finalized');
    });

    // Ticket status changed to attended
    s.on('support:ticket-attended', (data: { ticketId: string }) => {
      if (data.ticketId === activeTicketId) {
        setTicketStatus(status => advanceStatus(status, 'attended'));
      }
    });

    // Attachment added by the other participant: reload persisted attachments
    s.on('support:attachment-added', (data: { ticketId: string }) => {
      if (data.ticketId !== activeTicketId) return;
      void getSupportTicketHistory(data.ticketId).then((res) => {
        const incoming = res.data?.attachments;
        if (!cancelled && incoming) setAttachments(current => mergeById(current, incoming));
      });
    });

    return () => { cancelled = true; };
  }, [isAdmin, activeTicketId]);
  const emitSocketEvent = useSupportSocket(isAdmin ? adminId : userId, listen, activeTicketId);

  useEffect(() => {
    if (messagesEndRef.current) messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isOpen]);

  function startNewTicket() {
    conversation.current++;
    draftTicket.current = true;
    setInput('');
    setSendFailed(false);
    setActiveTicketId(uuidv4());
    setFallback(null);
    setMessages([]);
    setAttachments([]);
    setAttachmentError(null);
    setTicketStatus(null); // Will be set to 'pending' on first message
    setView('chat');
  };

  const isFinancialIssue = issueCategory === 'deposit_missing' || issueCategory === 'transfer_missing';
  const isSuggestion = issueCategory === 'beta_bug';
  const issueLimit = isSuggestion ? 2000 - suggestionPrefix.length : 5000;
  const issueTooLong = issueMessage.length > issueLimit;
  const canSubmitIssue = !isReportingIssue && !issueTooLong && issueMessage.trim().length > 0;

  const submitIssue = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmitIssue) return;
    const message = (isSuggestion ? suggestionPrefix : '') + issueMessage.trim();
    const transactionReference = isFinancialIssue ? issueReference.trim() || undefined : undefined;
    const tableReference = issueCategory === 'table_error' ? issueTableReference.trim() || undefined : undefined;
    setIsReportingIssue(true);
    setIssueError(null);
    try {
      const result = await createSupportIssue(isSuggestion ? { category: 'beta_bug', message } : {
        category: issueCategory,
        message,
        transactionReference,
        tableReference,
        occurredAt: new Date().toISOString(),
      });
      if (result.error || !result.data?.ticket_id || !result.data.message_id) {
        setIssueError(result.error || 'No fue posible registrar el reclamo. Inténtalo de nuevo.');
        return;
      }

      const ticketId = result.data.ticket_id;
      setSelectedIssue({ id: ticketId, display_reference: result.data.display_reference, user_id: userId, category: issueCategory, description: message, transaction_reference: transactionReference ?? null, table_reference: tableReference ?? null, occurred_at: new Date().toISOString(), status: 'open', resolution_notes: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
      setIssueMessages([{ id: result.data.message_id, ticket_id: ticketId, message, from_admin: false, created_at: new Date().toISOString() }]);
      setIssueMessage('');
      setIssueReference('');
      setIssueTableReference('');
      setView('issues');
    } catch {
      setIssueError(reportUnconfirmed);
    } finally {
      setIsReportingIssue(false);
    }
  };

  // Solo el botón de una consulta activa y sin finalizar ofrece el cierre.
  const handleCloseTicket = async (ticketId: string) => {
    const thread = conversation.current;
    setIsClosingTicket(true);
    try {
      const result = await closeSupportTicket(ticketId);
      if (result.error) { console.error('Error closing ticket:', result.error); return; }
      if (thread === conversation.current) setTicketStatus('finalized');
      emitSocketEvent('support:ticket-finalized', { ticketId });
    } finally {
      setIsClosingTicket(false);
    }
  };

  const sendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || !userId || isFinalized || isSending) return;

    const ticketId = activeTicketId || userId;
    const trimmed = input.trim();
    const thread = conversation.current;
    setSendFailed(false);
    setInput('');
    setIsSending(true);

    // Optimistic UI
    const optimisticMsg: ChatMessage = {
      id: uuidv4(),
      sender: 'Tú',
      text: trimmed,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      ticketId,
    };
    setMessages(prev => [...prev, optimisticMsg]);

    let confirmedId: string | undefined;
    try {
      // First message in a new ticket: create the ticket
      if (draftTicket.current && !isAdmin) {
        const result = await createSupportTicket(ticketId, trimmed);
        if (!result.data?.message_id) return;
        confirmedId = result.data.message_id;
        if (thread === conversation.current) {
          if (result.data.display_reference) setChatReference({ id: ticketId, code: result.data.display_reference });
          draftTicket.current = false;
          setTicketStatus(current => advanceStatus(current, 'pending'));
          // La unión inicial pudo rechazarse mientras el ticket era un borrador.
          emitSocketEvent('support:join', ticketId);
        }
        emitSocketEvent('support:ticket-created', { ticketId });
      } else {
        // Subsequent messages: use RPC
        const result = await appendSupportMessage(ticketId, trimmed);
        if (!result.data?.message_id) return;
        confirmedId = result.data.message_id;
        emitSocketEvent('support:message-created', { ticketId, messageId: confirmedId });
        // Auto-transition: if admin replies to pending, it becomes attended
        if (isAdmin && ticketStatus === 'pending') {
          if (thread === conversation.current) setTicketStatus(current => advanceStatus(current, 'attended'));
          emitSocketEvent('support:ticket-attended', { ticketId });
        }
      }
    } catch {
      // El socket solo difunde: su fallo no invalida un mensaje ya persistido.
    } finally {
      if (thread === conversation.current) {
        const id = confirmedId;
        setMessages(prev => {
          // El historial puede incluir ya la fila persistida cuando llega el recibo.
          if (!id || prev.some(msg => msg.id === id)) return prev.filter(msg => msg !== optimisticMsg);
          return prev.map(msg => msg === optimisticMsg ? { ...msg, id } : msg);
        });
        if (!id) {
          setInput(trimmed);
          setSendFailed(true);
        }
      }
      setIsSending(false);
    }
  };

  const handleFileSelect = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeTicketId || isFinalized) return;
    // Reset input so same file can be re-selected
    e.target.value = '';
    const thread = conversation.current;
    
    setIsUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const result = await uploadSupportAttachment(activeTicketId, formData).catch(() => null);
      if (!result || result.error || !result.data?.id) {
        if (thread === conversation.current) {
          setMessages(prev => [...prev, {
            id: uuidv4(),
            sender: 'Sistema',
            text: result?.error ? `Error: ${result.error}` : 'No pudimos confirmar la subida del archivo.',
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            ticketId: activeTicketId,
          }]);
        }
        return;
      }
      const uploaded = result.data;
      if (thread === conversation.current) {
        setAttachments(prev => prev.some(a => a.id === uploaded.id)
          ? prev
          : [...prev, { ...uploaded, file_name: uploaded.file_name || file.name }]);
        setAttachmentError(null);
      }
      emitSocketEvent('support:attachment-added', { ticketId: activeTicketId, attachmentId: uploaded.id });
    } finally {
      setIsUploading(false);
    }
  }, [activeTicketId, isFinalized, emitSocketEvent]);

  const openAttachment = useCallback(async (attachment: SupportAttachment) => {
    if (!attachment.storage_path || openingAttachmentId) return;
    setFallback(null);
    setOpeningAttachmentId(attachment.id);
    setAttachmentError(null);
    // Abrir la ventana de forma síncrona dentro del clic evita el bloqueo de popups en Safari iOS.
    const request: { popup: Window | null } = { popup: null };
    pendingOpen.current = request;
    try {
      const popup = window.open('', '_blank');
      request.popup = popup;
      if (popup) popup.opener = null;
      const result = await getSupportAttachmentUrl(attachment.storage_path);
      // La limpieza de useLayoutEffect cancela la solicitud y cierra la
      // ventana al salir de esta vista, incluso al volver al mismo ticket.
      if (pendingOpen.current !== request) return;
      if (result.error || !result.data) {
        popup?.close();
        setAttachmentError(result.error || 'No se pudo abrir el adjunto.');
        return;
      }
      const url = new URL(result.data);
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
        throw new Error('URL de adjunto inválida');
      }
      if (popup && !popup.closed) {
        popup.location.href = url.href;
      } else {
        setFallback({ url: url.href, name: attachment.file_name });
      }
    } catch {
      if (pendingOpen.current !== request) return;
      request.popup?.close();
      setAttachmentError('No se pudo abrir el adjunto.');
    } finally {
      if (pendingOpen.current === request) {
        pendingOpen.current = null;
        setOpeningAttachmentId(null);
      }
    }
  }, [openingAttachmentId]);

  const fallbackLink = fallback && (
    <p role="status">
      <a href={fallback.url} target="_blank" rel="noopener noreferrer"
        className={embedded ? 'break-all text-adm-accent underline' : 'break-all text-brand-gold-light underline'}>
        Abrir {fallback.name} en otra pestaña
      </a>
    </p>
  );

  const sendAlert = sendFailed && (
    <p role="alert" className={embedded ? 'px-4 text-sm text-adm-danger' : 'text-base text-danger'}>
      No se pudo confirmar el envío. Revisa la conversación antes de reintentar.
    </p>
  );

  if (embedded) {
    // Vista incrustada del panel admin: usa los tokens adm-* del tema activo.
    const mine = (sender: string) => sender === 'Tú' || (isAdmin && sender === 'Soporte')
    return (
      <div className="flex h-full flex-col">
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4">
          {messages.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <span className="flex size-10 items-center justify-center rounded-full border border-adm-line-strong text-adm-fg-muted">
                <MessageSquare className="size-5" />
              </span>
              <p className="text-[13px] text-adm-fg-muted">Sin mensajes previos</p>
            </div>
          ) : (
            messages.map((msg) => (
              <div key={msg.id} className={`flex max-w-[85%] flex-col ${mine(msg.sender) ? 'items-end self-end' : 'items-start self-start'}`}>
                <span className="mb-1 px-1 text-[11px] text-adm-fg-subtle">
                  {msg.sender} · {msg.time}
                </span>
                <div
                  className={`rounded-xl px-3 py-2 text-[13px] leading-relaxed ${
                    mine(msg.sender) ? 'rounded-tr-sm bg-adm-inverse text-adm-inverse-fg' : 'rounded-tl-sm border border-adm-line bg-adm-surface-2 text-adm-fg'
                  }`}
                >
                  {msg.text}
                </div>
              </div>
            ))
          )}
          <div ref={messagesEndRef} />
        </div>

        {attachments.length > 0 && (
          <div className="border-t border-adm-line bg-adm-surface-2 px-4 py-2" aria-label="Adjuntos del ticket">
            <p className="mb-1.5 text-[11px] font-medium text-adm-fg-subtle">Adjuntos ({attachments.length})</p>
            <ul className="flex flex-wrap gap-1.5">
              {attachments.map((att) => (
                <li key={att.id}>
                  <button
                    type="button"
                    disabled={!att.storage_path || openingAttachmentId === att.id}
                    onClick={() => void openAttachment(att)}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-[6px] border border-adm-line-strong bg-adm-surface px-2.5 py-1 text-[12px] font-medium text-adm-fg transition-colors hover:bg-adm-hover disabled:opacity-50"
                  >
                    <span className="truncate">📎 {att.file_name}</span>
                  </button>
                </li>
              ))}
            </ul>
            {fallbackLink}
            {attachmentError && <p role="alert" className="mt-1.5 text-[12px] text-adm-danger">{attachmentError}</p>}
          </div>
        )}

        {sendAlert}
        {isFinalized ? (
          <div className="flex flex-col items-center gap-3 border-t border-adm-line bg-adm-surface-2 p-4">
            <p className="flex items-center gap-2 text-[13px] font-medium text-adm-success">
              <CheckCircle2 className="size-4" />
              Chat finalizado
            </p>
            <p className="text-center text-[12px] text-adm-fg-muted">Esta consulta ha sido cerrada.</p>
            {!isAdmin && (
              <button
                onClick={startNewTicket}
                className="h-10 w-full rounded-[6px] bg-adm-inverse text-[13px] font-medium text-adm-inverse-fg transition-colors hover:bg-adm-inverse/85"
              >
                Iniciar nueva consulta
              </button>
            )}
          </div>
        ) : (
          <form onSubmit={sendMessage} className="flex gap-2 border-t border-adm-line bg-adm-surface p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] lg:pb-3">
            <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf" className="hidden" onChange={handleFileSelect} />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading || isFinalized}
              className="flex size-10 shrink-0 items-center justify-center rounded-[6px] border border-adm-line-strong text-adm-fg-muted transition-colors hover:bg-adm-hover hover:text-adm-fg disabled:opacity-50"
              title="Adjuntar archivo"
              aria-label="Adjuntar archivo"
            >
              <Paperclip className="size-4" />
            </button>
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={isFinalized || isSending}
              aria-label={isAdmin ? 'Responder al usuario' : 'Escribe tu consulta'}
              placeholder={isAdmin ? "Responder al usuario..." : "Escribe tu consulta..."}
              className="h-10 min-w-0 flex-1 rounded-[6px] border border-adm-line-strong bg-adm-surface px-3 text-base text-adm-fg placeholder:text-adm-fg-subtle focus-visible:border-adm-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-adm-accent/25 sm:text-sm"
            />
            <button
              type="submit"
              disabled={isSending || !input.trim()}
              aria-label="Enviar"
              className="flex size-10 shrink-0 items-center justify-center rounded-[6px] bg-adm-inverse text-adm-inverse-fg transition-colors hover:bg-adm-inverse/85 disabled:opacity-50"
            >
              <Send className="size-4" />
            </button>
          </form>
        )}
      </div>
    );
  }

  const headerTitle =
    view === 'list' ? 'Soporte' : view === 'issue' ? 'Reportar un problema' : view === 'issues' ? 'Mis reclamos' : isFinalized ? 'Consulta cerrada' : 'Consulta con soporte';
  const headerDescription =
    view === 'list'
      ? 'Escríbenos o reporta un problema con tu saldo o una mesa.'
      : view === 'chat'
        ? isFinalized
          ? 'Esta consulta quedó archivada.'
          : 'Te responde el equipo del club.'
        : undefined;

  const footer =
    view === 'chat' ? (
      isFinalized ? (
        <div className="space-y-3 text-center">
          <p className="flex items-center justify-center gap-2 text-base font-semibold text-[#7fe0a6]">
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
            Consulta finalizada
          </p>
          <button type="button" onClick={startNewTicket} className={supportPrimary}>
            Nueva consulta
          </button>
        </div>
      ) : (
        <form onSubmit={sendMessage} className="flex items-end gap-2">
          <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf" className="hidden" onChange={handleFileSelect} />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading || isFinalized}
            aria-label="Adjuntar archivo"
            title="Adjuntar archivo"
            className="inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-[#8b6b2e]/70 text-[#d9d3bf] transition-colors hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light disabled:opacity-50"
          >
            <Paperclip className="h-5 w-5" aria-hidden="true" />
          </button>
          <label htmlFor="support-message" className="sr-only">
            Mensaje para soporte
          </label>
          <input
            id="support-message"
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={isFinalized || isSending}
            placeholder="Escribe tu mensaje…"
            className="h-14 min-w-0 flex-1 rounded-lg border border-[#8b6b2e]/70 bg-[#0a0a0a] px-4 text-lg text-text-premium caret-brand-gold outline-none transition-colors placeholder:text-[#8a8478] focus:border-brand-gold focus:ring-2 focus:ring-brand-gold/35 disabled:opacity-50"
          />
          <button
            type="submit"
            aria-label="Enviar mensaje"
            disabled={!input.trim() || isSending}
            className="inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-brand-gold text-[#0a0a0a] transition-colors hover:bg-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light disabled:opacity-50"
          >
            <Send className="h-5 w-5" aria-hidden="true" />
          </button>
        </form>
      )
    ) : undefined;

  const backButton =
    view !== 'list' ? (
      <button
        type="button"
        onClick={() => (view === 'issues' && selectedIssue ? setSelectedIssue(null) : setView('list'))}
        aria-label="Volver"
        className="-ml-2 inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-lg text-[#d9d3bf] transition-colors hover:bg-[#35180f] hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
      >
        <ChevronLeft className="h-6 w-6" aria-hidden="true" />
      </button>
    ) : undefined;

  return (
    <PlayerSheet
      open={isOpen}
      onClose={() => setIsOpen(false)}
      variant="full"
      title={headerTitle}
      description={view === 'chat' && chatReference && chatReference.id === activeTicketId
        ? <Reference key={chatReference.id} code={chatReference.code} />
        : headerDescription}
      closeLabel="Cerrar soporte"
      headerStart={backButton}
      footer={footer}
    >
      {view === 'chat' && !isFinalized && activeTicketId && messages.length > 0 && (
        <div className="flex justify-end pt-3">
          <button
            type="button"
            onClick={() => void handleCloseTicket(activeTicketId)}
            disabled={isClosingTicket}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[#8b6b2e]/60 px-3 text-base font-semibold text-[#d9d3bf] transition-colors hover:border-[#e74c3c]/70 hover:text-[#f08a7e] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light disabled:opacity-50"
          >
            <Lock className="h-4 w-4" aria-hidden="true" />
            Cerrar consulta
          </button>
        </div>
      )}

      {view === 'list' ? (
        <div className="space-y-8 pt-2">
          <div className="space-y-3">
            <button type="button" onClick={startNewTicket} className={supportPrimary}>
              <PlusCircle className="h-5 w-5" aria-hidden="true" />
              Nueva consulta
            </button>
            <button type="button" onClick={() => setView('issue')} className={supportRow}>
              <AlertTriangle className="h-6 w-6 shrink-0 text-brand-gold-light" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block text-lg font-semibold text-text-premium">Reportar un problema</span>
                <span className="block text-base text-[#bdb7a6]">Fichas, partidas o sugerencias de mejora</span>
              </span>
              <ChevronRight className="h-5 w-5 shrink-0 text-[#c5a059]" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedIssue(null);
                setView('issues');
              }}
              className={supportRow}
            >
              <Clock className="h-6 w-6 shrink-0 text-brand-gold-light" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block text-lg font-semibold text-text-premium">Mis reclamos</span>
                <span className="block text-base text-[#bdb7a6]">Consulta el estado y las respuestas del caso</span>
              </span>
              <ChevronRight className="h-5 w-5 shrink-0 text-[#c5a059]" aria-hidden="true" />
            </button>
          </div>

          <section aria-labelledby="support-history">
            <h3 id="support-history" className="border-b border-[#8b6b2e]/45 pb-2 font-display text-[1.375rem] font-bold text-text-premium">
              Tus consultas
            </h3>
            {tickets.length === 0 ? (
              <p className="py-8 text-center text-lg text-[#bdb7a6]">No tienes consultas previas.</p>
            ) : (
              <ul className="divide-y divide-[#8b6b2e]/30">
                {tickets.map((ticket) => (
                  <li key={ticket.id}>
                    <button
                      type="button"
                      onClick={() => {
                        conversation.current++;
                        draftTicket.current = false;
                        setInput('');
                        setSendFailed(false);
                        setMessages([]);
                        setAttachments([]);
                        setAttachmentError(null);
                        setActiveTicketId(ticket.id);
                        setFallback(null);
                        setTicketStatus(current => activeTicketId === ticket.id
                          ? advanceStatus(current, ticket.status)
                          : ticket.status);
                        setView('chat');
                      }}
                      className="-mx-2 flex min-h-[4.5rem] w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-3 text-left transition-colors hover:bg-[#1b0d08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-lg font-semibold text-text-premium">{ticket.title}</span>
                        <span className="block text-base tabular-nums text-[#bdb7a6]">{ticket.date}</span>
                      </span>
                      <span
                        className={`shrink-0 rounded-full border px-2.5 py-0.5 text-sm font-semibold ${
                          ticket.status === 'finalized' ? 'border-[#8b6b2e]/50 text-[#bdb7a6]' : 'border-brand-gold/70 text-brand-gold-light'
                        }`}
                      >
                        {ticket.status === 'finalized' ? 'Cerrada' : 'Abierta'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : view === 'issue' ? (
        <form onSubmit={submitIssue} className="space-y-6 pt-2">
          <fieldset>
            <legend className="mb-3 text-base font-semibold text-text-premium">Motivo del reporte</legend>
            <div className="space-y-2">
              {issueCategoryOptions.map((option) => {
                const isSelected = issueCategory === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => { setIssueError(null); setIssueCategory(option.value); }}
                    aria-pressed={isSelected}
                    className={`flex min-h-16 w-full items-center gap-3 rounded-lg border px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light ${
                      isSelected ? 'border-brand-gold bg-[#0a2c20]' : 'border-[#8b6b2e]/50 hover:border-[#c5a059]'
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className={`block text-lg font-semibold ${isSelected ? 'text-brand-gold-light' : 'text-text-premium'}`}>{option.label}</span>
                      <span className="block text-base leading-snug text-[#bdb7a6]">{option.description}</span>
                    </span>
                    {isSelected ? <CheckCircle2 aria-hidden="true" className="h-6 w-6 shrink-0 text-brand-gold" /> : null}
                  </button>
                );
              })}
            </div>
          </fieldset>
          {isFinancialIssue ? (
            <div className="space-y-2">
              <label htmlFor="issue-reference" className="block text-base font-semibold text-text-premium">
                Referencia del movimiento
              </label>
              <input id="issue-reference" placeholder={issueCategory === 'transfer_missing' ? 'TRF-1' : 'REC-1'} value={issueReference} onChange={(event) => setIssueReference(event.target.value)} required className={supportField} />
              <p className="text-base text-[#bdb7a6]">
                La encuentras en el detalle del movimiento, en tu Billetera. Si no tienes referencia, elige «Otro problema».
              </p>
            </div>
          ) : null}
          {issueCategory === 'table_error' ? (
            <div className="space-y-2">
              <label htmlFor="issue-table" className="block text-base font-semibold text-text-premium">
                Mesa
              </label>
              <input id="issue-table" placeholder="M-1 o MAN-27" value={issueTableReference} onChange={(event) => setIssueTableReference(event.target.value)} required className={supportField} />
            </div>
          ) : null}
          <div className="space-y-2">
            <label htmlFor="issue-message" className="block text-base font-semibold text-text-premium">
              {isSuggestion ? '¿Qué te gustaría mejorar?' : '¿Qué pasó?'}
            </label>
            <textarea
              id="issue-message"
              value={issueMessage}
              onChange={(event) => setIssueMessage(event.target.value)}
              required
              maxLength={issueLimit}
              rows={5}
              className={`${supportField} h-auto resize-none py-3 leading-relaxed`}
            />
          </div>
          {issueTooLong || issueError ? (
            <p role="alert" className="text-base font-semibold text-brand-gold-light">
              {issueTooLong ? `Acorta el mensaje a ${issueLimit} caracteres.` : issueError}
            </p>
          ) : null}
          <button type="submit" disabled={!canSubmitIssue} className={supportPrimary}>
            {isReportingIssue ? 'Enviando…' : isSuggestion ? 'Enviar sugerencia' : 'Enviar reporte'}
          </button>
        </form>
      ) : view === 'issues' ? (
        <div className="space-y-4 pt-2">
          {selectedIssue ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-lg font-semibold text-text-premium">{issueCategoryLabel(selectedIssue)}</p>
                <IssueStatusTag status={selectedIssue.status} />
              </div>
              <p className="rounded-lg border border-[#8b6b2e]/40 bg-[#0a0a0a] p-4 text-lg leading-relaxed text-[#d9d3bf] [overflow-wrap:anywhere]">{selectedIssue.description}</p>
              {(selectedIssue.display_reference || selectedIssue.category === 'beta_bug') && (
                <p className="select-text break-all text-base text-brand-gold-light">Referencia · {selectedIssue.display_reference ? <Reference code={selectedIssue.display_reference} /> : selectedIssue.id}</p>
              )}
              {selectedIssue.category === 'beta_bug' && selectedIssue.description.startsWith('[Voz beta · ') && (
                <BetaVoicePlayer key={selectedIssue.id} ticketId={selectedIssue.id} />
              )}
              <IssueAttachmentList key={`${selectedIssue.id}-${attachmentVersion}`} ticketId={selectedIssue.id} />
              <ul className="space-y-3">
                {issueMessages.map((message) => (
                  <li
                    key={message.id}
                    className={`rounded-lg p-4 ${message.from_admin ? 'bg-[#0a2c20] shadow-[inset_0_0_0_1px_rgba(197,160,89,0.45)]' : 'bg-[#1b0d08] shadow-[inset_0_0_0_1px_rgba(139,107,46,0.4)]'}`}
                  >
                    <p className="mb-1 text-sm font-semibold text-[#c5a059]">{message.from_admin ? 'Administración' : 'Tú'}</p>
                    <p className="text-lg leading-snug text-text-premium [overflow-wrap:anywhere]">{message.message}</p>
                  </li>
                ))}
              </ul>
              {selectedIssue.status !== 'closed' && selectedIssue.status !== 'resolved' ? (
                <IssueAttachmentComposer
                  ticketId={selectedIssue.id}
                  onUploaded={() => setAttachmentVersion((version) => version + 1)}
                />
              ) : null}
              {selectedIssue.status !== 'closed' && selectedIssue.status !== 'resolved' ? (
                <button
                  type="button"
                  onClick={async () => {
                    const viewAtRequest = issueView.current;
                    const result = await closeIssueTicket(selectedIssue.id);
                    if (viewAtRequest === issueView.current && !result.error) {
                      setSelectedIssue({ ...selectedIssue, status: 'closed' });
                      setIssueMessages((current) => [
                        ...current,
                        { id: crypto.randomUUID(), ticket_id: selectedIssue.id, from_admin: false, message: 'El caso fue cerrado por el jugador.', created_at: new Date().toISOString() },
                      ]);
                    }
                  }}
                  className="inline-flex min-h-12 items-center rounded-lg border border-[#e74c3c]/60 px-4 text-base font-semibold text-[#f08a7e] transition-colors hover:bg-[#2a0f0c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
                >
                  Cerrar caso
                </button>
              ) : null}
            </>
          ) : issues.length === 0 ? (
            <p className="py-8 text-center text-lg text-[#bdb7a6]">No tienes reclamos registrados.</p>
          ) : (
            <ul className="divide-y divide-[#8b6b2e]/30 border-y border-[#8b6b2e]/30">
              {issues.map((issue) => (
                <li key={issue.id}>
                  <button
                    type="button"
                    onClick={() => { setIssueMessages([]); setSelectedIssue(issue); }}
                    className="-mx-2 flex min-h-[4.5rem] w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-3 text-left transition-colors hover:bg-[#1b0d08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
                  >
                    <span className="min-w-0 flex-1 text-lg font-semibold text-text-premium">{issue.display_reference && issue.display_reference + ' · '}{issueCategoryLabel(issue)}</span>
                    <IssueStatusTag status={issue.status} />
                    <ChevronRight className="h-5 w-5 shrink-0 text-[#c5a059]" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className={`flex flex-col gap-3 py-4 ${messages.length === 0 ? 'min-h-full' : ''}`} role="log" aria-label="Conversación con soporte">
          {sendAlert}
          {messages.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
              <MessageSquare className="mb-3 h-9 w-9 text-[#c5a059]" aria-hidden="true" />
              <p className="font-display text-[1.5rem] font-bold text-text-premium">¿En qué te ayudamos?</p>
              <p className="mt-2 max-w-[32ch] text-base text-[#bdb7a6]">Escribe tu consulta y el equipo del club te responderá por aquí.</p>
            </div>
          ) : (
            messages.map((msg) => {
              const mine = msg.sender === 'Tú';
              return (
                <div key={msg.id} className={`flex max-w-[85%] flex-col ${mine ? 'items-end self-end' : 'items-start self-start'}`}>
                  <span className="mb-1 px-1 text-sm text-[#bdb7a6]">
                    {mine ? 'Tú' : msg.sender} · <span className="tabular-nums">{msg.time}</span>
                  </span>
                  <div
                    className={`rounded-xl px-4 py-2.5 text-lg leading-snug text-text-premium [overflow-wrap:anywhere] ${
                      mine ? 'rounded-tr-sm bg-[#0a2c20] shadow-[inset_0_0_0_1px_rgba(197,160,89,0.45)]' : 'rounded-tl-sm bg-[#1b0d08] shadow-[inset_0_0_0_1px_rgba(139,107,46,0.4)]'
                    }`}
                  >
                    {msg.text}
                  </div>
                </div>
              );
            })
          )}
          {attachments.length > 0 && (
            <section aria-label="Adjuntos de la consulta" className="mt-2 space-y-2 border-t border-[#8b6b2e]/40 pt-3">
              <p className="text-sm font-semibold text-[#c5a059]">Adjuntos ({attachments.length})</p>
              <ul className="flex flex-wrap gap-2">
                {attachments.map((att) => (
                  <li key={att.id}>
                    <button
                      type="button"
                      disabled={!att.storage_path || openingAttachmentId === att.id}
                      onClick={() => void openAttachment(att)}
                      className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg border border-[#8b6b2e]/70 bg-[#1b0d08] px-3 py-2 text-base font-semibold text-text-premium transition-colors hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light disabled:opacity-50"
                    >
                      <span className="truncate">📎 {att.file_name}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {fallbackLink}
              {attachmentError && <p role="alert" className="text-base text-danger">{attachmentError}</p>}
            </section>
          )}
          <div ref={messagesEndRef} />
        </div>
      )}
    </PlayerSheet>
  );
}

const supportPrimary =
  'inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-lg bg-brand-gold px-6 text-lg font-bold text-[#0a0a0a] transition-colors hover:bg-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light disabled:opacity-60';
const supportRow =
  'flex min-h-[4.5rem] w-full items-center gap-4 rounded-lg border border-[#8b6b2e]/60 px-4 py-3 text-left transition-colors hover:border-brand-gold hover:bg-[#1b0d08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light';
const supportField =
  'h-14 w-full rounded-lg border border-[#8b6b2e]/70 bg-[#0a0a0a] px-4 text-lg text-text-premium caret-brand-gold outline-none transition-colors focus:border-brand-gold focus:ring-2 focus:ring-brand-gold/35';

const ISSUE_STATUS: Record<string, { label: string; className: string }> = {
  open: { label: 'Abierto', className: 'border-brand-gold/70 text-brand-gold-light' },
  investigating: { label: 'En revisión', className: 'border-[#c5a059]/60 text-brand-gold-light' },
  resolved: { label: 'Resuelto', className: 'border-[#2ecc71]/45 text-[#7fe0a6]' },
  closed: { label: 'Cerrado', className: 'border-[#8b6b2e]/50 text-[#bdb7a6]' },
};

function IssueStatusTag({ status }: { status: string }) {
  const look = ISSUE_STATUS[status] ?? { label: status, className: 'border-[#8b6b2e]/50 text-[#bdb7a6]' };
  return <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-sm font-semibold ${look.className}`}>{look.label}</span>;
}

function issueCategoryLabel({ category, description }: AdminIssueTicket) {
  if (category === 'beta_bug') return description.startsWith(suggestionPrefix) ? 'Sugerencia' : 'Reporte de Beta 1';
  return issueCategoryOptions.find((option) => option.value === category)?.label ?? category.replaceAll('_', ' ');
}

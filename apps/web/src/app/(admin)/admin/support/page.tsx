import { tracked } from '@/lib/tracking';
import { listAllTickets } from '@/app/actions/support';
import { createClient } from '@/utils/supabase/server';
import { SupportConversationList } from '@/components/admin/SupportConversationList';
import { AlertCircle } from 'lucide-react';
import { Badge } from '@/components/admin/ui/badge';
import { Card } from '@/components/admin/ui/card';
import { EmptyState } from '@/components/admin/ui/empty-state';
import { PageHeader } from '@/components/admin/ui/page-header';

export default async function AdminSupportPage(props: { searchParams?: Promise<{ ticket?: string }> }) {
  const { searchParams } = props
  const { ticket } = (await searchParams) ?? {};
  const selectedTicketId = typeof ticket === 'string' ? ticket : undefined;
  const supabase = await createClient();

  // Fetch tickets with user profile info
  const { data: tickets, error } = await supabase
    .from('support_tickets')
    .select(`
      *,
      user:profiles!support_tickets_user_profiles_fkey(username, full_name, avatar_url)
    `)
    .order('updated_at', { ascending: false });

  if (error) {
    return (
      <div>
        <PageHeader title="Soporte" />
        <Card>
          <EmptyState tone="danger" icon={<AlertCircle />} title={`Error al cargar soporte: ${error.message}`} />
        </Card>
      </div>
    );
  }

  const initial = await tracked(supabase, 'ticket', tickets ?? [], ticket => ticket.id);
  if (selectedTicketId && !initial.some(ticket => ticket.id === selectedTicketId)) {
    const selected = await listAllTickets(undefined, selectedTicketId);
    if (selected.data?.[0]) initial.unshift(selected.data[0]);
  }

  // Get current admin user
  const { data: { user } } = await supabase.auth.getUser();

  return (
    <div>
      <PageHeader
        title="Soporte"
        description="Responde en tiempo real a las consultas de los jugadores."
        actions={<Badge tone="success" dot>Servicio en línea</Badge>}
      />
      <SupportConversationList initialTickets={initial} adminId={user?.id || ''} initialTicketId={selectedTicketId} />
    </div>
  );
}

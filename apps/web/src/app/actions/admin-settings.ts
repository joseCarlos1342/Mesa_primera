"use server";

import { ensureAdminWithAal2 } from './admin-guard'

import { createClient } from "@/utils/supabase/server";

const RULEBOOK_MAX_LENGTH = 50_000;
const RAW_HTML_PATTERN = /<\/?[a-z][\s\S]*>/i;
const MARKDOWN_LINK_PATTERN = /\[[^\]]*]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

function validateRulebookContent(content: string) {
  if (!content) throw new Error("El reglamento no puede estar vacío");
  if (content.length > RULEBOOK_MAX_LENGTH) throw new Error("El reglamento es demasiado largo");
  if (RAW_HTML_PATTERN.test(content)) throw new Error("El reglamento no permite HTML crudo");

  for (const match of content.matchAll(MARKDOWN_LINK_PATTERN)) {
    const href = match[1]?.trim().toLowerCase() ?? "";
    const isAllowed = href.startsWith("https://") || href.startsWith("http://") || href.startsWith("mailto:") || href.startsWith("/");
    if (!isAllowed) throw new Error("El reglamento contiene enlaces no permitidos");
  }
}


export async function getRulebook(): Promise<string> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("site_settings")
    .select("value")
    .eq("id", "rulebook")
    .maybeSingle();

  if (error) throw error;
  return data?.value?.content || "";
}

export async function updateRulebook(newContent: string) {
  const content = newContent.trim();
  validateRulebookContent(content);

  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);
  const { error } = await supabase.rpc('admin_publish_rulebook', { p_content: content });
  if (error) throw error;
  return { success: true };
}

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';

// Initialize Supabase client with service role key (for DB updates)
const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabase = createClient(supabaseUrl, supabaseServiceKey);

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN!;
const TELEGRAM_API = `https://api.telegram.org/bot${BOT_TOKEN}`;

interface TelegramUpdate {
  update_id: number;
  callback_query?: {
    id: string;
    from: { id: number; username?: string; first_name: string };
    message: {
      message_id: number;
      chat: { id: number };
      text?: string;
    };
    data: string;
  };
}

interface OrderData {
  id: string;
  nama: string;
  lantai: string;
  buah: string[];
  bukti_path: string;
  status: string;
  hp: string;
  kode_lacak: string;
  created_at: string;
}

function escapeMarkdown(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&');
}

async function sendTelegramMessage(chatId: number | string, text: string, replyMarkup?: object) {
  const payload: any = {
    chat_id: chatId,
    text,
    parse_mode: 'MarkdownV2',
  };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  
  const res = await fetch(`${TELEGRAM_API}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}

async function editTelegramMessage(chatId: number | string, messageId: number, text: string) {
  const res = await fetch(`${TELEGRAM_API}/editMessageText`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: 'MarkdownV2',
    }),
  });
  return res.json();
}

async function answerCallbackQuery(callbackQueryId: string, text?: string) {
  await fetch(`${TELEGRAM_API}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
  });
}

function formatOrderMessage(order: OrderData): string {
  const fruits = order.buah.join(', ');
  const date = new Date(order.created_at).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  
  return `🔔 *PESANAN BARU*\n\n` +
    `📋 *Kode Lacak:* \`${escapeMarkdown(order.kode_lacak)}\`\n` +
    `👤 *Nama:* ${escapeMarkdown(order.nama)}\n` +
    `🏢 *Lantai:* ${escapeMarkdown(order.lantai)}\n` +
    `📞 *HP:* ${escapeMarkdown(order.hp)}\n` +
    `🍓 *Buah:* ${escapeMarkdown(fruits)}\n` +
    `📦 *Status:* ${order.status === 'selesai' ? '✅ Selesai' : '🆕 Baru'}\n` +
    `🕐 *Waktu:* ${date}\n` +
    `🔗 *Bukti:* [Lihat Foto](${escapeMarkdown(`${supabaseUrl}/storage/v1/object/public/bukti-bayar/${order.bukti_path}`)})`;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const update = req.body as TelegramUpdate;

  // Handle callback query (user clicked "Konfirmasi")
  if (update.callback_query) {
    const { id: callbackQueryId, from, message, data } = update.callback_query;
    
    // Parse callback data: "confirm_order:{order_id}"
    if (data.startsWith('confirm_order:')) {
      const orderId = data.split(':')[1];
      
      try {
        // Update order status to 'selesai' in Supabase
        const { error } = await supabase
          .from('orders')
          .update({ status: 'selesai' })
          .eq('id', orderId);
        
        if (error) {
          console.error('Supabase update error:', error);
          await answerCallbackQuery(callbackQueryId, '❌ Gagal update status');
          return res.status(500).json({ error: 'Failed to update order' });
        }
        
        // Edit the message to show confirmed
        const newText = message.text ? message.text + '\n\n✅ *DIKONFIRMASI OLEH ADMIN*' : '✅ Pesanan dikonfirmasi';
        await editTelegramMessage(message.chat.id, message.message_id, newText);
        await answerCallbackQuery(callbackQueryId, '✅ Pesanan dikonfirmasi');
        
        console.log(`Order ${orderId} confirmed by ${from.username || from.first_name}`);
        return res.status(200).json({ ok: true });
      } catch (err) {
        console.error('Error confirming order:', err);
        await answerCallbackQuery(callbackQueryId, '❌ Terjadi kesalahan');
        return res.status(500).json({ error: 'Internal error' });
      }
    }
    
    // Unknown callback
    await answerCallbackQuery(callbackQueryId, '❓ Aksi tidak dikenal');
    return res.status(200).json({ ok: true });
  }

  // No callback query - could be other updates (message, etc.)
  console.log('Received non-callback update:', update);
  return res.status(200).json({ ok: true });
}
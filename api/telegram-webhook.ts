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

// IMMEDIATE response to callback query - stops the loading spinner
async function answerCallbackQuery(callbackQueryId: string, text?: string, showAlert = false) {
  await fetch(`${TELEGRAM_API}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ 
      callback_query_id: callbackQueryId, 
      text,
      show_alert: showAlert  // true = show as popup alert
    }),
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
      
      // IMMEDIATELY answer callback query - stops loading spinner!
      // Fire and forget - don't await the rest
      answerCallbackQuery(callbackQueryId, '✅ Memproses konfirmasi...', false);
      
      // Respond to Telegram immediately (within 100ms)
      res.status(200).json({ ok: true });
      
      // Continue processing in background
      try {
        console.log(`[CALLBACK] Processing confirmation for order ${orderId} by ${from.username || from.first_name}`);
        
        // Update order status to 'selesai' in Supabase
        console.log(`[CALLBACK] Updating order ${orderId} status to 'selesai'...`);
        const { error, data } = await supabase
          .from('orders')
          .update({ status: 'selesai' })
          .eq('id', orderId)
          .select();
        
        if (error) {
          console.error(`[CALLBACK] Supabase update error for ${orderId}:`, error);
          // Send follow-up message since we already answered callback
          await sendTelegramMessage(message.chat.id, `❌ Gagal update status untuk pesanan \`${escapeMarkdown(orderId)}\`\nError: ${escapeMarkdown(error.message)}`);
          await answerCallbackQuery(callbackQueryId, `❌ Gagal: ${error.message}`, true);
          return;
        }
        
        console.log(`[CALLBACK] Order ${orderId} updated successfully:`, data);
        
        // Edit the message to show confirmed
        const newText = (message.text || '') + '\n\n✅ *DIKONFIRMASI OLEH ADMIN*';
        await editTelegramMessage(message.chat.id, message.message_id, newText);
        
        // Send success notification (as alert popup)
        await answerCallbackQuery(callbackQueryId, '✅ Pesanan berhasil dikonfirmasi!', true); // show_alert = true shows popup
        
        console.log(`[CALLBACK] Order ${orderId} confirmed by ${from.username || from.first_name}`);
      } catch (err) {
        console.error(`[CALLBACK] Error confirming order ${orderId}:`, err);
        await sendTelegramMessage(message.chat.id, `❌ Terjadi kesalahan saat konfirmasi pesanan \`${escapeMarkdown(orderId)}\``);
        await answerCallbackQuery(callbackQueryId, '❌ Terjadi kesalahan', true);
      }
      
      return;
    }
    
    // Unknown callback
    await answerCallbackQuery(callbackQueryId, '❓ Aksi tidak dikenal', true);
    return res.status(200).json({ ok: true });
  }

  // No callback query - could be other updates (message, etc.)
  console.log('Received non-callback update:', update);
  return res.status(200).json({ ok: true });
}
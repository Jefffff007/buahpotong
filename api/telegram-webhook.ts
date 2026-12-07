import type { VercelRequest, VercelResponse } from '@vercel/node';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN!;
const TELEGRAM_API = `https://api.telegram.org/bot${BOT_TOKEN}`;
const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL!;
const SUPABASE_ACCESS_TOKEN = process.env.SUPABASE_ACCESS_TOKEN!;
const PROJECT_REF = 'hqwkthmebrzeirumsyhj';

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
      show_alert: showAlert
    }),
  });
}

// Update order via Supabase Management API with timeout
async function updateOrderStatusViaManagementApi(orderId: string): Promise<{ success: boolean; error?: string }> {
  console.log(`[CALLBACK] SUPABASE_ACCESS_TOKEN available: ${!!SUPABASE_ACCESS_TOKEN}`);
  console.log(`[CALLBACK] SUPABASE_ACCESS_TOKEN length: ${SUPABASE_ACCESS_TOKEN?.length || 0}`);
  console.log(`[CALLBACK] PROJECT_REF: ${PROJECT_REF}`);
  console.log(`[CALLBACK] orderId: ${orderId}`);
  
  if (!SUPABASE_ACCESS_TOKEN) {
    return { success: false, error: 'SUPABASE_ACCESS_TOKEN not configured' };
  }
  
  try {
    const apiUrl = `https://api.supabase.com/v1/projects/${PROJECT_REF}/database/query`;
    console.log(`[CALLBACK] Calling Management API: ${apiUrl}`);
    
    // Add timeout controller
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000); // 10 second timeout
    
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${SUPABASE_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: `UPDATE public.orders SET status = 'selesai' WHERE id = '${orderId}';`
      }),
      signal: controller.signal,
    });
    
    clearTimeout(timeoutId);
    
    console.log(`[CALLBACK] Management API response status: ${response.status}`);
    
    const result = await response.json();
    console.log(`[CALLBACK] Management API response body:`, result);
    
    if (!response.ok) {
      return { success: false, error: result.message || `HTTP ${response.status}: ${response.statusText}` };
    }
    
    return { success: true };
  } catch (err) {
    console.error(`[CALLBACK] Management API exception:`, err);
    if (err instanceof Error) {
      return { success: false, error: `${err.name}: ${err.message}` };
    }
    return { success: false, error: String(err) };
  }
}

// IMMEDIATE response to callback query - stops the loading spinner
async function answerCallbackQuery(callbackQueryId: string, text?: string, showAlert = false) {
  await fetch(`${TELEGRAM_API}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ 
      callback_query_id: callbackQueryId, 
      text,
      show_alert: showAlert
    }),
  });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const update = req.body as any;

  // Handle callback query (user clicked "Konfirmasi")
  if (update.callback_query) {
    const { id: callbackQueryId, from, message, data } = update.callback_query;
    
    // Parse callback data: "confirm_order:{order_id}"
    if (data.startsWith('confirm_order:')) {
      const orderId = data.split(':')[1];
      
      // IMMEDIATELY answer callback query - stops loading spinner!
      answerCallbackQuery(callbackQueryId, '✅ Memproses konfirmasi...', false);
      
      // Respond to Telegram immediately (within 100ms)
      res.status(200).json({ ok: true });
      
      // Continue processing in background
      try {
        console.log(`[CALLBACK] Processing confirmation for order ${orderId} by ${from.username || from.first_name}`);
        
        // Update order status via Management API
        console.log(`[CALLBACK] Updating order ${orderId} status to 'selesai' via Management API...`);
        const { success, error } = await updateOrderStatusViaManagementApi(orderId);
        
        if (!success) {
          console.error(`[CALLBACK] Management API error for ${orderId}:`, error);
          await sendTelegramMessage(message.chat.id, `❌ Gagal update status untuk pesanan \`${escapeMarkdown(orderId)}\`\nError: ${escapeMarkdown(error || 'Unknown error')}`);
          await answerCallbackQuery(callbackQueryId, `❌ Gagal: ${error}`, true);
          return;
        }
        
        console.log(`[CALLBACK] Order ${orderId} updated successfully via Management API`);
        
        // Edit the message to show confirmed
        const newText = (message.text || '') + '\n\n✅ *DIKONFIRMASI OLEH ADMIN*';
        await editTelegramMessage(message.chat.id, message.message_id, newText);
        
        // Send success notification (as alert popup)
        await answerCallbackQuery(callbackQueryId, '✅ Pesanan berhasil dikonfirmasi!', true);
        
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

  // No callback query
  console.log('Received non-callback update:', update);
  return res.status(200).json({ ok: true });
}

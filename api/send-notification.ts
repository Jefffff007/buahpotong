import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabase = createClient(supabaseUrl, supabaseServiceKey);

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN!;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID!;
const TELEGRAM_API = `https://api.telegram.org/bot${BOT_TOKEN}`;

interface OrderPayload {
  order_id: string;
  nama: string;
  lantai: string;
  buah: string[];
  bukti_path: string;
  hp: string;
  kode_lacak: string;
  created_at: string;
}

function escapeMarkdown(text: string): string {
  return text
    .replace(/[_*[\]()~`>#+\-=|{!}]/g, '\\$&')
    .replace(/\./g, '\\.');
}

function formatOrderMessage(order: OrderPayload): string {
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
    `📦 *Status:* 🆕 Baru\n` +
    `🕐 *Waktu:* ${escapeMarkdown(date)}`;
}

async function sendTelegramWithPhotoFile(chatId: string, imageBuffer: Buffer, fileName: string, caption: string, replyMarkup: object) {
  // Use FormData with Buffer directly (Node.js style)
  const formData = new FormData();
  formData.append('chat_id', chatId);
  formData.append('caption', caption);
  formData.append('parse_mode', 'MarkdownV2');
  formData.append('reply_markup', JSON.stringify(replyMarkup));
  
  // Convert Buffer to Uint8Array for Blob
  const uint8Array = new Uint8Array(imageBuffer);
  const blob = new Blob([uint8Array], { type: 'image/jpeg' });
  formData.append('photo', blob, fileName);
  
  const res = await fetch(`${TELEGRAM_API}/sendPhoto`, {
    method: 'POST',
    body: formData,
  });
  return res.json();
}

async function sendTelegramMessage(chatId: string, text: string, replyMarkup?: object) {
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

// Download image from Supabase storage
async function downloadImage(bucket: string, path: string): Promise<Buffer> {
  const { data, error } = await supabase.storage
    .from(bucket)
    .download(path);
  
  if (error || !data) {
    throw new Error(`Failed to download image: ${error?.message}`);
  }
  
  const arrayBuffer = await data.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const authHeader = req.headers.authorization;
  const expectedSecret = process.env.SUPABASE_WEBHOOK_SECRET;
  
  if (expectedSecret && authHeader !== `Bearer ${expectedSecret}`) {
    console.warn('Unauthorized webhook attempt');
    return res.status(401).json({ error: 'Unauthorized' });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const order = req.body as OrderPayload;
    
    if (!order.order_id || !order.nama) {
      return res.status(400).json({ error: 'Invalid payload' });
    }

    console.log('Sending notification for order:', order.order_id);

    // Format message
    const message = formatOrderMessage(order);
    
    // Create inline keyboard with "Konfirmasi" button
    const replyMarkup = {
      inline_keyboard: [
        [
          {
            text: '✅ Konfirmasi Pesanan',
            callback_data: `confirm_order:${order.order_id}`,
          },
        ],
      ],
    };

    // Try to download and send photo as file
    try {
      console.log('Downloading image from storage:', order.bukti_path);
      const imageBuffer = await downloadImage('bukti-bayar', order.bukti_path);
      console.log('Image downloaded, size:', imageBuffer.length);
      
      const photoResult = await sendTelegramWithPhotoFile(
        CHAT_ID, 
        imageBuffer, 
        order.bukti_path, 
        message, 
        replyMarkup
      );
      
      if (photoResult.ok) {
        console.log('Photo notification sent successfully as file');
        return res.status(200).json({ ok: true, method: 'photo-file' });
      } else {
        console.warn('Photo send failed:', photoResult);
      }
    } catch (photoError) {
      console.warn('Failed to download/send photo, falling back to message:', photoError);
    }

    // Fallback: send message with link
    const buktiUrl = `${supabaseUrl}/storage/v1/object/public/bukti-bayar/${order.bukti_path}`;
    const messageWithLink = message + `\n\n📸 *Bukti Bayar:* [Klik di sini](${buktiUrl})`;
    const msgResult = await sendTelegramMessage(CHAT_ID, messageWithLink, replyMarkup);
    
    if (msgResult.ok) {
      console.log('Message notification sent successfully');
      return res.status(200).json({ ok: true, method: 'message' });
    } else {
      console.error('Failed to send Telegram message:', msgResult);
      return res.status(500).json({ error: 'Failed to send notification', details: msgResult });
    }

  } catch (error) {
    console.error('Error in send-notification:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
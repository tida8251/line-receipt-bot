const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const Anthropic = require('@anthropic-ai/sdk');

const app = express();

const LINE_CHANNEL_SECRET = process.env.LINE_CHANNEL_SECRET;
const LINE_CHANNEL_ACCESS_TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });

// Signature verification middleware
app.use('/webhook', (req, res, next) => {
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
    req.rawBody = Buffer.concat(chunks);
    req.body = JSON.parse(req.rawBody.toString());
    next();
  });
});

function verifySignature(req) {
  const signature = req.headers['x-line-signature'];
  const hash = crypto
    .createHmac('SHA256', LINE_CHANNEL_SECRET)
    .update(req.rawBody)
    .digest('base64');
  return hash === signature;
}

app.post('/webhook', async (req, res) => {
  if (!verifySignature(req)) {
    return res.status(403).send('Invalid signature');
  }
  res.status(200).send('OK');

  const events = req.body.events || [];
  for (const event of events) {
    if (event.type === 'message') {
      await handleMessage(event);
    }
  }
});

async function handleMessage(event) {
  const { replyToken, message, source } = event;

  try {
    if (message.type === 'image') {
      // Send "reading..." reply first
      await replyMessage(replyToken, [
        { type: 'text', text: '📷 レシートを読み取り中...' }
      ]);

      // Download image from LINE
      const imageBuffer = await downloadLineImage(message.id);
      const base64Image = imageBuffer.toString('base64');

      // Ask Claude to read the receipt
      const result = await readReceiptWithClaude(base64Image);

      if (result === null) {
        // Not a receipt, do nothing
        return;
      }

      // Push reply (since replyToken is used up)
      await pushMessage(source.groupId || source.userId || source.roomId, result);

    } else if (message.type === 'text') {
      const text = message.text.trim();

      if (text === '合計' || text === '集計') {
        await replyMessage(replyToken, [
          { type: 'text', text: '💡 レシートの画像を送ってください！\n自動で金額を読み取って合計します。' }
        ]);
      } else if (text === 'ヘルプ' || text === 'help') {
        await replyMessage(replyToken, [
          {
            type: 'text',
            text: '🧾 領収書BOT の使い方\n\n📷 レシート画像を送る\n→ 金額を自動で読み取ります\n\n複数枚のレシートが写っていてもOK！\nまとめて合計を計算します。'
          }
        ]);
      }
    }
  } catch (err) {
    console.error('Error handling message:', err);
    try {
      await pushMessage(
        source.groupId || source.userId || source.roomId,
        '❌ エラーが発生しました。もう一度お試しください。'
      );
    } catch (e) {
      console.error('Failed to send error message:', e);
    }
  }
}

async function downloadLineImage(messageId) {
  const response = await axios.get(
    `https://api-data.line.me/v2/bot/message/${messageId}/content`,
    {
      headers: { Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}` },
      responseType: 'arraybuffer'
    }
  );
  return Buffer.from(response.data);
}

async function readReceiptWithClaude(base64Image) {
  const response = await anthropic.messages.create({
    model: 'claude-opus-4-5',
    max_tokens: 500,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/jpeg',
              data: base64Image
            }
          },
          {
            type: 'text',
            text: `この画像を確認してください。

まず、これはレシート・領収書・請求書の画像ですか？
レシート・領収書でない場合は「SKIP」とだけ返してください。

レシート・領収書の場合は以下のフォーマットで返答してください：

【読み取り結果】
レシート①: ¥XXXX（店名があれば記載）
レシート②: ¥XXXX（店名があれば記載）
...

━━━━━━━━━
合計: ¥XXXX（X件）

注意：
- 合計金額（税込）を優先して読み取る
- 複数のレシートがあれば全て読み取る
- 金額が読み取れない場合は「読み取り不可」と記載`
          }
        ]
      }
    ]
  });

  const text = response.content[0].text.trim();
  if (text === 'SKIP' || text.startsWith('SKIP')) {
    return null; // Not a receipt, skip
  }
  return text;
}

async function replyMessage(replyToken, messages) {
  await axios.post(
    'https://api.line.me/v2/bot/message/reply',
    { replyToken, messages },
    { headers: { Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}`, 'Content-Type': 'application/json' } }
  );
}

async function pushMessage(to, text) {
  await axios.post(
    'https://api.line.me/v2/bot/message/push',
    { to, messages: [{ type: 'text', text }] },
    { headers: { Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}`, 'Content-Type': 'application/json' } }
  );
}

app.get('/', (req, res) => res.send('Receipt BOT is running! 🧾'));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));

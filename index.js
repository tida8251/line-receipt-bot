const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const Anthropic = require('@anthropic-ai/sdk');

const app = express();

const LINE_CHANNEL_SECRET = process.env.LINE_CHANNEL_SECRET;
const LINE_CHANNEL_ACCESS_TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });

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
      await replyMessage(replyToken, [
        { type: 'text', text: '📷 明細を読み取り中...' }
      ]);

      const imageBuffer = await downloadLineImage(message.id);
      const base64Image = imageBuffer.toString('base64');

      const result = await readReceiptWithClaude(base64Image);

      if (result === null) {
        return;
      }

      await pushMessage(source.groupId || source.userId || source.roomId, result);

    } else if (message.type === 'text') {
      const text = message.text.trim();

      if (text === '合計' || text === '集計') {
        await replyMessage(replyToken, [
          { type: 'text', text: '💡 レシートや明細の画像を送ってください！\n自動で金額を読み取って合計します。' }
        ]);
      } else if (text === 'ヘルプ' || text === 'help') {
        await replyMessage(replyToken, [
          {
            type: 'text',
            text: '🧾 領収書BOT の使い方\n\n📷 以下の画像を送るだけ！\n・レシート・領収書\n・振込明細・送金履歴\n・オンライン注文確認\n・銀行・決済アプリの明細\n・請求書\n\n複数枚が写っていてもOK！\nまとめて合計を計算します。'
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
            text: 'この画像を確認してください。\n\n以下のいずれかに該当する画像ですか？\n- レシート・領収書\n- 振込明細・送金履歴\n- オンライン注文確認・購入明細\n- 銀行・決済アプリの支払い履歴\n- 請求書・インボイス\n\n上記に該当しない場合（料理写真・風景写真・人物写真など）は「SKIP」とだけ返してください。\n\n該当する場合は以下のフォーマットで返答してください：\n\n【読み取り結果】\n明細①: ¥XXXX（内容・店名・振込先などがあれば記載）\n明細②: ¥XXXX（内容・店名・振込先などがあれば記載）\n...\n\n━━━━━━━━━\n合計: ¥XXXX（X件）\n\n注意：\n- 支払い金額・振込金額・合計金額を優先して読み取る\n- 複数の明細がある場合は全て読み取る\n- 手数料は別途記載する\n- 金額が読み取れない場合は「読み取り不可」と記載'
          }
        ]
      }
    ]
  });

  const text = response.content[0].text.trim();
  if (text === 'SKIP' || text.startsWith('SKIP')) {
    return null;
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

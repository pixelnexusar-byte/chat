/**
 * ============================================================================
 * NEFA LiveWork OS // Servidor Puente WhatsApp Web (Baileys + Express)
 * ============================================================================
 * Instrucciones:
 * 1. Ejecuta: npm install
 * 2. Ejecuta: npm start
 * 3. En NEFA LiveWork OS pega: http://localhost:3001
 */

const express = require('express');
const cors = require('cors');
const pino = require('pino');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3001;

let currentQR = null;
let connectionStatus = 'disconnected'; // 'disconnected' | 'qr_ready' | 'connected'
let sock = null;
let incomingMessagesQueue = [];

// Inicializar sesión de WhatsApp Web
async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('nefa_wa_session');
    const { version } = await fetchLatestBaileysVersion();

    sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: true, // También muestra el QR en consola por comodidad
        auth: state,
        browser: ['NEFA LiveWork OS', 'Chrome', '2.6.0']
    });

    sock.ev.on('creds.update', saveCreds);

    // Manejo de estados de conexión y generación de QR
    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            currentQR = qr;
            connectionStatus = 'qr_ready';
            console.log('⚡ Nuevo código QR generado para NEFA LiveWork OS');
        }

        if (connection === 'close') {
            const shouldReconnect =
                lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            connectionStatus = 'disconnected';
            currentQR = null;
            console.log('❌ Conexión cerrada. Reconectando:', shouldReconnect);
            if (shouldReconnect) {
                setTimeout(connectToWhatsApp, 3000);
            }
        } else if (connection === 'open') {
            connectionStatus = 'connected';
            currentQR = null;
            console.log('✅ ¡WhatsApp Web vinculado exitosamente con NEFA LiveWork OS!');
        }
    });

    // Escuchar mensajes entrantes reales desde WhatsApp
    sock.ev.on('messages.upsert', async (m) => {
        if (m.type !== 'notify') return;
        for (const msg of m.messages) {
            if (!msg.key.fromMe && msg.message) {
                const remoteJid = msg.key.remoteJid;
                const pushName = msg.pushName || remoteJid.split('@')[0];
                const text =
                    msg.message.conversation ||
                    msg.message.extendedTextMessage?.text ||
                    '[Archivo multimedia recibido]';

                incomingMessagesQueue.push({
                    id: msg.key.id,
                    from: remoteJid,
                    sender: pushName,
                    text: text,
                    timestamp: Date.now()
                });
            }
        }
    });
}

// Endpoint 1: Obtener QR y estado de conexión
app.get('/qr', (req, res) => {
    res.json({
        status: connectionStatus,
        qr: currentQR
    });
});

// Endpoint 2: Polling de mensajes entrantes para el frontend
app.get('/messages', (req, res) => {
    const messages = [...incomingMessagesQueue];
    incomingMessagesQueue = []; // Limpiar cola tras entregar
    res.json({
        status: connectionStatus,
        messages
    });
});

// Endpoint 3: Enviar mensaje real a un número o JID de WhatsApp
app.post('/send', async (req, res) => {
    try {
        const { to, text } = req.body;
        if (!sock || connectionStatus !== 'connected') {
            return res.status(400).json({ error: 'WhatsApp no está conectado aún.' });
        }
        if (!to || !text) {
            return res.status(400).json({ error: 'Faltan parámetros "to" o "text".' });
        }

        // Formatear número si no incluye @s.whatsapp.net
        const jid = to.includes('@') ? to : `${to.replace(/\D/g, '')}@s.whatsapp.net`;
        await sock.sendMessage(jid, { text });

        res.json({ success: true, to: jid });
    } catch (error) {
        console.error('Error enviando mensaje:', error);
        res.status(500).json({ error: 'No se pudo enviar el mensaje por WhatsApp.' });
    }
});

app.listen(PORT, () => {
    console.log(`🚀 Puente NEFA WhatsApp escuchando en http://localhost:${PORT}`);
    connectToWhatsApp();
});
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

// Almacén de sesiones múltiples por usuario (ej. ?session=martin)
const sessions = {};

function getSession(sessionId = 'default') {
    const cleanId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '') || 'default';
    if (!sessions[cleanId]) {
        sessions[cleanId] = {
            currentQR: null,
            connectionStatus: 'disconnected',
            sock: null,
            incomingMessagesQueue: [],
            initializing: false
        };
    }
    return { id: cleanId, data: sessions[cleanId] };
}

// Inicializar sesión individual de WhatsApp Web por usuario
async function connectToWhatsApp(sessionId = 'default') {
    const { id, data } = getSession(sessionId);
    if (data.initializing || data.connectionStatus === 'connected') return;
    data.initializing = true;

    try {
        const { state, saveCreds } = await useMultiFileAuthState(`nefa_wa_session_${id}`);
        const { version } = await fetchLatestBaileysVersion();

        const sock = makeWASocket({
            version,
            logger: pino({ level: 'silent' }),
            printQRInTerminal: true,
            auth: state,
            browser: [`NEFA OS (${id})`, 'Chrome', '3.1.0']
        });

        data.sock = sock;
        sock.ev.on('creds.update', saveCreds);

        sock.ev.on('connection.update', (update) => {
            const { connection, lastDisconnect, qr } = update;

            if (qr) {
                data.currentQR = qr;
                data.connectionStatus = 'qr_ready';
                console.log(`⚡ QR generado para usuario [${id}]`);
            }

            if (connection === 'close') {
                data.initializing = false;
                const shouldReconnect =
                    lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
                data.connectionStatus = 'disconnected';
                data.currentQR = null;
                if (shouldReconnect) {
                    setTimeout(() => connectToWhatsApp(id), 3000);
                }
            } else if (connection === 'open') {
                data.initializing = false;
                data.connectionStatus = 'connected';
                data.currentQR = null;
                console.log(`✅ WhatsApp vinculado para usuario [${id}]`);
            }
        });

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

                    data.incomingMessagesQueue.push({
                        id: msg.key.id,
                        from: remoteJid,
                        sender: pushName,
                        text: text,
                        timestamp: Date.now()
                    });
                }
            }
        });
    } catch (err) {
        data.initializing = false;
        console.error(`Error iniciando sesión ${id}:`, err);
    }
}

// Endpoint 1: Obtener QR y estado de conexión de la sesión del usuario
app.get('/qr', (req, res) => {
    const sessionId = req.query.session || 'default';
    const { id, data } = getSession(sessionId);
    if (data.connectionStatus === 'disconnected' && !data.initializing) {
        connectToWhatsApp(id);
    }
    res.json({
        session: id,
        status: data.connectionStatus,
        qr: data.currentQR
    });
});

// Endpoint 2: Polling de mensajes entrantes para el usuario
app.get('/messages', (req, res) => {
    const sessionId = req.query.session || 'default';
    const { id, data } = getSession(sessionId);
    const messages = [...data.incomingMessagesQueue];
    data.incomingMessagesQueue = [];
    res.json({
        session: id,
        status: data.connectionStatus,
        messages
    });
});

// Endpoint 3: Enviar mensaje real desde la sesión del usuario
app.post('/send', async (req, res) => {
    try {
        const { to, text, session } = req.body;
        const { data } = getSession(session || 'default');
        if (!data.sock || data.connectionStatus !== 'connected') {
            return res.status(400).json({ error: 'Tu sesión de WhatsApp no está conectada aún.' });
        }
        if (!to || !text) {
            return res.status(400).json({ error: 'Faltan parámetros "to" o "text".' });
        }

        const jid = to.includes('@') ? to : `${to.replace(/\D/g, '')}@s.whatsapp.net`;
        await data.sock.sendMessage(jid, { text });

        res.json({ success: true, to: jid });
    } catch (error) {
        console.error('Error enviando mensaje:', error);
        res.status(500).json({ error: 'No se pudo enviar el mensaje por WhatsApp.' });
    }
});

app.listen(PORT, () => {
    console.log(`🚀 Puente Multisesión NEFA WhatsApp escuchando en puerto ${PORT}`);
});
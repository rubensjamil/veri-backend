// ============================================
// SERVER VERI - Orquestrador de Rotas
// Versão completa com Stripe + InfinitePay
// ============================================
const express = require('express');
const cors = require('cors');

require('dotenv').config();

const app = express();

app.use(cors({
    origin: "*",
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
}));

// ============================================================
// WEBHOOK DO STRIPE (precisa vir ANTES do express.json())
// O Stripe exige o corpo raw para validar a assinatura
// ============================================================
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

app.post('/api/webhook/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
    const sig = req.headers['stripe-signature'];
    const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!sig || !endpointSecret) {
        return res.status(400).json({ error: 'Assinatura ou secret ausente' });
    }

    let event;
    try {
        event = stripe.webhooks.constructEvent(req.body, sig, endpointSecret);
    } catch (err) {
        console.error('Erro na verificação do webhook Stripe:', err.message);
        return res.status(400).json({ error: 'Assinatura inválida' });
    }

    console.log('Webhook Stripe recebido: ' + event.type);

    if (event.type === 'checkout.session.completed') {
        const session = event.data.object;
        const metadata = session.metadata || {};
        console.log('✅ Pagamento Stripe confirmado: ' + session.id);
        // O processamento completo é feito no módulo checkout (que também tem a rota,
        // mas esta rota raw é a que o Stripe vai chamar de fato)
        try {
            const checkoutRouter = require('./modules/checkout');
            // Reencaminha internamente não é trivial, então deixamos o módulo
            // registrar a mesma rota. Como as duas rotas não podem coexistir,
            // o módulo checkout NÃO deve registrar o webhook novamente.
            // Por isso, a lógica de registro está encapsulada aqui.
            const { registrarTransacao } = require('./modules/checkout');
            if (typeof registrarTransacao === 'function') {
                await registrarTransacao(session, metadata);
                console.log('✅ Transação Stripe gravada no PostgreSQL');
            }
        } catch (dbErr) {
            console.error('⚠️ Erro ao gravar transação Stripe:', dbErr.message);
        }
    }

    return res.json({ status: 'ok' });
});

// ============================================================
// JSON PADRÃO PARA AS DEMAIS ROTAS
// ============================================================
app.use(express.json());

// ============================================================
// ROTA DO MOTOR DE ANÁLISE (veri-api.js)
// ============================================================
const veriApi = require('./veri-api');
app.use('/', veriApi);

// ============================================================
// ROTAS DE CHECKOUT (Stripe: cartão, boleto, internacional)
// ============================================================
const checkoutRouter = require('./modules/checkout');
app.use('/api', checkoutRouter);

// ============================================================
// ROTAS DE CHECKOUT (InfinitePay: PIX, cartão Brasil)
// ============================================================
const infinitepayRouter = require('./modules/infinitepay');
app.use('/api', infinitepayRouter);

// ============================================================
// HEALTH CHECK
// ============================================================
app.get('/health', function(req, res) {
    var versao = '3.2.1';
    try {
        versao = require('./veri-api').VERSAO_API || '3.2.1';
    } catch (e) {}
    res.json({
        status: 'online',
        versao_api: versao,
        timestamp: new Date().toISOString(),
        provedores: ['stripe', 'infinitepay']
    });
});

// ============================================================
// INICIA O SERVIDOR
// ============================================================
var PORT = process.env.PORT || 3000;
app.listen(PORT, function() {
    console.log('===========================================');
    console.log('VERI Server rodando na porta ' + PORT);
    console.log('===========================================');
    console.log('Rotas operacionais:');
    console.log('  - POST /enriquecer');
    console.log('  - GET  /teste-cnpj/:cnpj');
    console.log('  - POST /analisar');
    console.log('');
    console.log('Rotas financeiras (Stripe):');
    console.log('  - POST /api/create-checkout-session');
    console.log('  - POST /api/webhook/stripe');
    console.log('');
    console.log('Rotas financeiras (InfinitePay):');
    console.log('  - POST /api/create-infinitepay-checkout');
    console.log('  - POST /api/webhook/infinitepay');
    console.log('');
    console.log('Rotas de saúde:');
    console.log('  - GET  /health');
    console.log('===========================================');
});
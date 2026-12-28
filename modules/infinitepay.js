// ============================================
// INFINITEPAY - Módulo Financeiro (PIX/Cartão)
// ============================================
const express = require('express');
const { Pool } = require('pg');
const router = express.Router();

// ============================================================
// CONEXÃO COM O POSTGRESQL
// ============================================================
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
});

pool.query('SELECT NOW()')
    .then(() => console.log('✅ PostgreSQL conectado no módulo InfinitePay'))
    .catch(err => console.error('❌ Erro ao conectar no PostgreSQL (InfinitePay):', err.message));

// ============================================================
// MAPEAMENTO DE PRODUTOS
// ============================================================
const PRODUTOS = {
    express: { name: 'VERI-EXPRESS', price_brl: 490, description: 'Análise Expressa', creditos: 1 },
    negocios: { name: 'VERI-NEGÓCIOS', price_brl: 990, description: 'Análise Detalhada', creditos: 2 },
    contratos: { name: 'VERI-CONTRATOS', price_brl: 990, description: 'Análise de Contratos', creditos: 2 },
    premium: { name: 'VERI-PREMIUM', price_brl: 1990, description: 'Pacote Completo', creditos: 4 },
    leads: { name: 'VERI-LEADS', price_brl: 490, description: 'Análise de Leads', creditos: 1 },
    carteiras: { name: 'VERI-CARTEIRAS', price_brl: 1990, description: 'Análise de Carteira de Clientes', creditos: 4 },
    links: { name: 'VERI-LINKS', price_brl: 490, description: 'Análise de Links e Sites', creditos: 1 }
};

const INFINITEPAY_HANDLE = process.env.INFINITEPAY_HANDLE || 'veri-platforms';
const INFINITEPAY_API_URL = 'https://api.checkout.infinitepay.io';
const INFINITEPAY_WEBHOOK_URL = process.env.INFINITEPAY_WEBHOOK_URL || 'https://veri-backend-o1d4.onrender.com/api/webhook/infinitepay';

// ============================================================
// 1. CRIA LINK DE CHECKOUT
// ============================================================
router.post('/create-infinitepay-checkout', async (req, res) => {
    try {
        const { produto, documento, licenciado_id, vendedor_id, customer_email } = req.body;
        const produtoData = PRODUTOS[produto];
        if (!produtoData) {
            return res.status(400).json({ error: 'Produto inválido' });
        }

        const orderNsu = 'VERI-' + produto + '-' + Date.now() + '-' + Math.random().toString(36).substring(2, 8);

        const payload = {
            handle: INFINITEPAY_HANDLE,
            order_nsu: orderNsu,
            redirect_url: (req.headers.origin || 'https://veri.app.br') + '/analise.html?pago=true&produto=' + produto,
            webhook_url: INFINITEPAY_WEBHOOK_URL,
            customer: {
                name: 'Cliente VERI',
                email: customer_email || '',
                phone: '',
                document: documento || ''
            },
            items: [{
                name: produtoData.name,
                description: produtoData.description,
                quantity: 1,
                price: produtoData.price_brl
            }],
            metadata: {
                produto: produto,
                documento: documento || '',
                licenciado_id: licenciado_id || '',
                vendedor_id: vendedor_id || ''
            }
        };

        const response = await fetch(INFINITEPAY_API_URL + '/links', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Erro InfinitePay:', response.status, errorText);
            return res.status(500).json({ error: 'Erro ao criar checkout no InfinitePay', details: errorText });
        }

        const data = await response.json();
        return res.json({
            id: orderNsu,
            url: data.url || data.checkout_url || data.link,
            order_nsu: orderNsu
        });

    } catch (err) {
        console.error('Erro ao criar checkout InfinitePay:', err);
        return res.status(500).json({ error: err.message });
    }
});

// ============================================================
// 2. FUNÇÃO DE REGISTRO NO POSTGRESQL
// ============================================================
async function registrarTransacao(payload, metadata) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const produto = metadata.produto || 'negocios';
        const customerDoc = metadata.documento || (payload.customer && payload.customer.document) || null;
        const customerEmail = (payload.customer && payload.customer.email) || '';
        const valorTotal = (payload.amount || payload.total || 0) / 100;
        const moeda = 'BRL';
        const metodoPagamento = payload.payment_method || 'pix';
        const provedor = 'infinitepay';
        const idExterno = payload.order_nsu || payload.id || ('IP-' + Date.now());
        const licenciadoId = metadata.licenciado_id || null;
        const vendedorId = metadata.vendedor_id || null;

        let userId = null;
        let creditosAtuais = 0;

        if (customerEmail) {
            const userResult = await client.query(
                'SELECT id, creditos FROM usuarios WHERE email = $1 AND excluido_em IS NULL LIMIT 1',
                [customerEmail]
            );
            if (userResult.rows.length > 0) {
                userId = userResult.rows[0].id;
                creditosAtuais = userResult.rows[0].creditos;
            }
        }

        if (!userId && customerDoc) {
            const userResult = await client.query(
                'SELECT id, creditos FROM usuarios WHERE documento = $1 AND excluido_em IS NULL LIMIT 1',
                [customerDoc]
            );
            if (userResult.rows.length > 0) {
                userId = userResult.rows[0].id;
                creditosAtuais = userResult.rows[0].creditos;
            }
        }

        const creditosAdicionar = PRODUTOS[produto] ? PRODUTOS[produto].creditos : 1;

        const transacaoResult = await client.query(
            `INSERT INTO transacoes 
            (documento, tipo, produto, creditos, descricao, valor, moeda, metodo_pagamento, provedor, taxa, valor_liquido, status, id_externo, vendedor_id, licenciado_id, confirmado_em)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW())
            RETURNING id`,
            [
                customerDoc || 'sem_documento',
                'credito_comprado',
                produto,
                creditosAdicionar,
                'Compra de créditos via InfinitePay (PIX)',
                valorTotal,
                moeda,
                metodoPagamento,
                provedor,
                0,
                valorTotal,
                'confirmado',
                idExterno,
                vendedorId || null,
                licenciadoId || null
            ]
        );
        const transacaoId = transacaoResult.rows[0].id;

        if (userId) {
            const novosCreditos = creditosAtuais + creditosAdicionar;
            await client.query(
                'UPDATE usuarios SET creditos = $1, total_gasto = total_gasto + $2, ultima_compra_em = NOW(), atualizado_em = NOW() WHERE id = $3',
                [novosCreditos, valorTotal, userId]
            );
        }

        const percentualVendedor = 10;
        const percentualLicenciado = 10;
        const percentualFundo = 10;

        if (licenciadoId) {
            const valorComissaoLicenciado = valorTotal * (percentualLicenciado / 100);
            await client.query(
                `INSERT INTO distribuicao_beneficios 
                (licenciado_id, transacao_id, pagador_documento, pagador_nivel, percentual, valor_base, valor_beneficio, tipo_beneficio, status)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
                [licenciadoId, transacaoId, customerDoc || 'sem_documento', 'licenciado', percentualLicenciado, valorTotal, valorComissaoLicenciado, 'pix', 'pendente']
            );

            await client.query(
                'UPDATE licenciados SET saldo_beneficios = saldo_beneficios + $1, tem_movimentacao = true, ultima_movimentacao_em = NOW(), atualizado_em = NOW() WHERE id = $2',
                [valorComissaoLicenciado, licenciadoId]
            );
        }

        if (vendedorId) {
            const valorComissaoVendedor = valorTotal * (percentualVendedor / 100);
            await client.query(
                `INSERT INTO distribuicao_beneficios 
                (licenciado_id, transacao_id, pagador_documento, pagador_nivel, percentual, valor_base, valor_beneficio, tipo_beneficio, status)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
                [vendedorId, transacaoId, customerDoc || 'sem_documento', 'vendedor', percentualVendedor, valorTotal, valorComissaoVendedor, 'pix', 'pendente']
            );
        }

        if (!licenciadoId && !vendedorId) {
            const valorFundo = valorTotal * (percentualFundo / 100);
            await client.query(
                `INSERT INTO fundo_marketing (tipo, valor, descricao, transacao_id, saldo_apos)
                VALUES ($1, $2, $3, $4, $5)`,
                ['entrada', valorFundo, 'Fundo de Marketing (venda sem licenciado/vendedor)', transacaoId, 0]
            );
        }

        if (userId) {
            await client.query(
                `INSERT INTO historico 
                (documento, tipo, descricao, creditos_delta, creditos_depois, valor_pago, metodo_pagamento, provedor, referencia_id)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
                [
                    customerDoc || 'sem_documento',
                    'compra_credito',
                    'Compra de ' + creditosAdicionar + ' crédito(s) via InfinitePay (PIX)',
                    creditosAdicionar,
                    userId ? (creditosAtuais + creditosAdicionar) : creditosAdicionar,
                    valorTotal,
                    metodoPagamento,
                    provedor,
                    transacaoId
                ]
            );
        }

        await client.query('COMMIT');
        console.log('✅ Transação InfinitePay registrada: ' + transacaoId);

        return { success: true, transacaoId: transacaoId };
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('❌ Erro ao registrar transação InfinitePay:', err.message);
        throw err;
    } finally {
        client.release();
    }
}

// ============================================================
// 3. WEBHOOK INFINITEPAY
// ============================================================
router.post('/webhook/infinitepay', async (req, res) => {
    try {
        const payload = req.body;
        console.log('Webhook InfinitePay recebido:', JSON.stringify(payload, null, 2));

        const status = payload.status || payload.payment_status;
        const metadata = payload.metadata || {};

        if (status === 'paid' || status === 'approved' || status === 'confirmed') {
            console.log('✅ Pagamento confirmado pelo InfinitePay');
            try {
                await registrarTransacao(payload, metadata);
                console.log('✅ Transação gravada no PostgreSQL (InfinitePay)');
            } catch (dbErr) {
                console.error('⚠️ Erro ao gravar no banco (InfinitePay):', dbErr.message);
            }
        } else {
            console.log('ℹ️ Webhook InfinitePay recebido com status:', status);
        }

        return res.json({ status: 'ok' });
    } catch (err) {
        console.error('Erro no webhook InfinitePay:', err);
        return res.status(500).json({ error: err.message });
    }
});

module.exports = router;
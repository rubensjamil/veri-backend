// ============================================
// CHECKOUT - Módulo Financeiro (Stripe + PostgreSQL)
// Versão completa com função registrarTransacao definida
// ============================================
const express = require('express');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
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
    .then(() => console.log('✅ PostgreSQL conectado no módulo checkout'))
    .catch(err => console.error('❌ Erro ao conectar no PostgreSQL:', err.message));

// ============================================================
// MAPEAMENTO DE PRODUTOS
// ============================================================
const PRODUTOS = {
    express: {
        name: 'VERI-EXPRESS',
        price_brl: 490,
        price_usd: 99,
        description: 'Análise Expressa',
        creditos: 1
    },
    negocios: {
        name: 'VERI-NEGÓCIOS',
        price_brl: 990,
        price_usd: 199,
        description: 'Análise Detalhada',
        creditos: 2
    },
    contratos: {
        name: 'VERI-CONTRATOS',
        price_brl: 990,
        price_usd: 199,
        description: 'Análise de Contratos',
        creditos: 2
    },
    premium: {
        name: 'VERI-PREMIUM',
        price_brl: 1990,
        price_usd: 399,
        description: 'Pacote Completo',
        creditos: 4
    },
    leads: {
        name: 'VERI-LEADS',
        price_brl: 490,
        price_usd: 99,
        description: 'Análise de Leads',
        creditos: 1
    },
    carteiras: {
        name: 'VERI-CARTEIRAS',
        price_brl: 1990,
        price_usd: 399,
        description: 'Análise de Carteira de Clientes',
        creditos: 4
    },
    links: {
        name: 'VERI-LINKS',
        price_brl: 490,
        price_usd: 99,
        description: 'Análise de Links e Sites',
        creditos: 1
    }
};

// ============================================================
// 1. CRIA SESSÃO DE CHECKOUT
// ============================================================
router.post('/create-checkout-session', async (req, res) => {
    try {
        const { produto, success_url, cancel_url, customer_email, country_code, documento, licenciado_id, vendedor_id } = req.body;

        const produtoData = PRODUTOS[produto];
        if (!produtoData) {
            return res.status(400).json({ error: 'Produto inválido' });
        }

        const isBr = (country_code || 'BR').toUpperCase() === 'BR';
        const currency = isBr ? 'brl' : 'usd';
        const price = isBr ? produtoData.price_brl : produtoData.price_usd;
        const taxEnabled = process.env.STRIPE_TAX_ENABLED === 'true' && !isBr;

        var successUrl = success_url;
        if (!successUrl) {
            var origin = req.headers.origin || 'https://veri.app.br';
            successUrl = origin + '/analise.html?pago=true&produto=' + produto;
        }
        var cancelUrl = cancel_url || req.headers.referer || req.headers.origin || 'https://veri.app.br';

        const sessionData = {
            payment_method_types: ['card', 'boleto', 'pix'],
            line_items: [{
                price_data: {
                    currency: currency,
                    product_data: {
                        name: produtoData.name,
                        description: produtoData.description,
                    },
                    unit_amount: price,
                },
                quantity: 1,
            }],
            mode: 'payment',
            success_url: successUrl,
            cancel_url: cancelUrl,
            metadata: {
                produto: produto,
                country: country_code || 'BR',
                tipo_analise: 'paga',
                documento: documento || '',
                licenciado_id: licenciado_id || '',
                vendedor_id: vendedor_id || ''
            },
            payment_intent_data: {
                metadata: {
                    produto: produto,
                    documento: documento || '',
                    licenciado_id: licenciado_id || '',
                    vendedor_id: vendedor_id || ''
                }
            }
        };

        if (taxEnabled) {
            sessionData.automatic_tax = { enabled: true };
            sessionData.tax_behavior = 'exclusive';
        }

        if (customer_email) {
            sessionData.customer_email = customer_email;
        }

        const session = await stripe.checkout.sessions.create(sessionData);

        return res.json({
            id: session.id,
            url: session.url,
        });

    } catch (err) {
        console.error('Erro ao criar sessão de checkout:', err);
        return res.status(500).json({ error: err.message });
    }
});

// ============================================================
// 2. FUNÇÃO DE REGISTRO NO POSTGRESQL
// ============================================================
async function registrarTransacao(session, metadata) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const produto = metadata.produto || 'negocios';
        const customerEmail = session.customer_details ? session.customer_details.email : '';
        const customerDoc = metadata.documento || null;
        const valorTotal = (session.amount_total || 0) / 100;
        const moeda = (session.currency || 'brl').toUpperCase();
        const metodoPagamento = session.payment_method_types ? session.payment_method_types[0] : 'card';
        const provedor = 'stripe';
        const idExterno = session.payment_intent || session.id;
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
                'Compra de créditos via Stripe',
                valorTotal,
                moeda,
                metodoPagamento,
                provedor,
                valorTotal * 0.039,
                valorTotal * 0.961,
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
                    'Compra de ' + creditosAdicionar + ' crédito(s) via Stripe',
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
        console.log('✅ Transação registrada no PostgreSQL: ' + transacaoId);

        return { success: true, transacaoId: transacaoId };
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('❌ Erro ao registrar transação:', err.message);
        throw err;
    } finally {
        client.release();
    }
}

// ============================================================
// EXPORTS
// ============================================================
module.exports = router;
module.exports.registrarTransacao = registrarTransacao;
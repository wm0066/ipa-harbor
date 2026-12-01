// 多 Apple ID 账号管理接口
const appleAccounts = require('../../utils/appleAccounts');
const database = require('../../utils/database');
const { clearIpatoolAccountCache } = require('../../utils/ipatoolAccount');
const { parseIpatoolOutput } = require('../../utils/ipatoolOutput');
const { execIpatool } = require('../../utils/ipatoolExec');
const { countryCodeFromStoreFront } = require('../../utils/storefront');
const { sendSuccess, sendError } = require('../../utils/apiResponse');

/**
 * 会话状态短缓存：避免每次打开菜单都重新拉起 ipatool 进程
 */
const sessionCache = new Map();
const SESSION_CACHE_TTL_MS = 15 * 1000;

/**
 * 读取某个账号目录里的真实会话状态
 * 直接调用 `ipatool auth info`（带该账号的 HOME），复用 ipatool 自身的解密逻辑
 */
async function readSessionState(account) {
    const home = appleAccounts.resolveHome(account);
    const cached = sessionCache.get(home);

    if (cached && Date.now() < cached.expiresAt) {
        return cached.state;
    }

    let state = { loggedIn: false, email: null, region: null };

    try {
        const { stdout, stderr } = await execIpatool(['auth', 'info'], {
            homeDir: home,
            timeout: 20000,
        });
        const parsed = parseIpatoolOutput(stdout, stderr);

        if (parsed.success && parsed.data?.email) {
            const storeFront = parsed.data.storeFront || parsed.data.storefront;
            state = {
                loggedIn: true,
                email: parsed.data.email,
                region: countryCodeFromStoreFront(storeFront) || null,
            };
        }
    } catch {
        /* 读取失败视为未登录 */
    }

    sessionCache.set(home, { state, expiresAt: Date.now() + SESSION_CACHE_TTL_MS });
    return state;
}

/** 账号状态变化后清缓存 */
function invalidateSessionCache(home) {
    if (home) {
        sessionCache.delete(home);
    } else {
        sessionCache.clear();
    }
}

function publicAccount(account, session, activeId) {
    return {
        id: account.id,
        email: session?.email || account.email || null,
        label: account.label || null,
        loggedIn: !!session?.loggedIn,
        region: session?.region || account.region || null,
        isActive: account.id === activeId,
        lastUsedAt: account.lastUsedAt || null,
        createdAt: account.createdAt || null,
    };
}

/**
 * GET /v1/auth/accounts
 */
async function listAccountsHandler(req, res) {
    try {
        const accounts = await database.listAppleAccounts();
        const active = await appleAccounts.getActiveAccount();
        const activeId = active?.id ?? null;

        const data = await Promise.all(
            accounts.map(async (account) => publicAccount(account, await readSessionState(account), activeId))
        );

        return sendSuccess(res, {
            message: '获取 Apple ID 列表成功',
            errorMessageCode: 'APPLE_ACCOUNTS_FETCH_SUCCESS',
            data: {
                accounts: data,
                activeAccountId: activeId,
            },
        });
    } catch (error) {
        return sendError(res, 500, {
            message: '获取 Apple ID 列表失败',
            errorMessageCode: 'APPLE_ACCOUNTS_FETCH_FAILED',
            error: error.message,
        });
    }
}

/**
 * POST /v1/auth/accounts  新建账号（仅创建隔离目录，登录仍走 /v1/auth/login）
 */
async function createAccountHandler(req, res) {
    try {
        // 新建账号不抢占当前激活账号：等该账号真正登录成功后再切换过去，
        // 否则用户中途放弃登录就会被留在一个未登录的空账号上
        const { email, label, activate = false } = req.body || {};

        const account = await appleAccounts.createAccount({
            email: email || null,
            label: label || null,
        });

        if (activate) {
            await appleAccounts.setActiveAccount(account.id);
        }

        return sendSuccess(res, {
            message: '已创建 Apple ID 账号',
            errorMessageCode: 'APPLE_ACCOUNT_CREATED',
            data: publicAccount(account, null, activate ? account.id : null),
        });
    } catch (error) {
        return sendError(res, 500, {
            message: '创建 Apple ID 账号失败',
            errorMessageCode: 'APPLE_ACCOUNT_CREATE_FAILED',
            error: error.message,
        });
    }
}

/**
 * POST /v1/auth/accounts/:id/switch
 */
async function switchAccountHandler(req, res) {
    try {
        const id = Number.parseInt(req.params.id, 10);
        if (!Number.isInteger(id)) {
            return sendError(res, 400, {
                message: '账号 ID 无效',
                errorMessageCode: 'APPLE_ACCOUNT_INVALID_ID',
            });
        }

        const account = await appleAccounts.setActiveAccount(id);
        invalidateSessionCache(appleAccounts.resolveHome(account));
        const session = await readSessionState(account);

        return sendSuccess(res, {
            message: session.loggedIn ? '已切换 Apple ID' : '已切换账号，该账号尚未登录',
            errorMessageCode: 'APPLE_ACCOUNT_SWITCHED',
            data: publicAccount(account, session, id),
        });
    } catch (error) {
        return sendError(res, 404, {
            message: '切换失败',
            errorMessageCode: 'APPLE_ACCOUNT_SWITCH_FAILED',
            error: error.message,
        });
    }
}

/**
 * PATCH /v1/auth/accounts/:id  修改备注名
 */
async function updateAccountHandler(req, res) {
    try {
        const id = Number.parseInt(req.params.id, 10);
        const { label, email } = req.body || {};

        await database.updateAppleAccount(id, {
            label: label === undefined ? undefined : (label || null),
            email: email === undefined ? undefined : (email || null),
        });

        const account = await database.getAppleAccount(id);
        if (!account) {
            return sendError(res, 404, {
                message: '账号不存在',
                errorMessageCode: 'APPLE_ACCOUNT_NOT_FOUND',
            });
        }

        const active = await appleAccounts.getActiveAccount();
        const session = await readSessionState(account);

        return sendSuccess(res, {
            message: '账号信息已更新',
            errorMessageCode: 'APPLE_ACCOUNT_UPDATED',
            data: publicAccount(account, session, active?.id ?? null),
        });
    } catch (error) {
        return sendError(res, 500, {
            message: '更新账号失败',
            errorMessageCode: 'APPLE_ACCOUNT_UPDATE_FAILED',
            error: error.message,
        });
    }
}

/**
 * DELETE /v1/auth/accounts/:id  撤销该账号会话并删除
 */
async function deleteAccountHandler(req, res) {
    try {
        const id = Number.parseInt(req.params.id, 10);
        const account = await database.getAppleAccount(id);

        if (!account) {
            return sendError(res, 404, {
                message: '账号不存在',
                errorMessageCode: 'APPLE_ACCOUNT_NOT_FOUND',
            });
        }

        const home = appleAccounts.resolveHome(account);

        // 先尝试撤销，失败不影响删除
        try {
            await execIpatool(['auth', 'revoke'], { homeDir: home, timeout: 15000 });
        } catch (error) {
            console.warn('撤销 Apple ID 会话失败（继续删除）:', error?.message || error);
        }

        clearIpatoolAccountCache(home);
        invalidateSessionCache(home);
        await appleAccounts.deleteAccount(id);

        const active = await appleAccounts.getActiveAccount();

        return sendSuccess(res, {
            message: '已删除该 Apple ID',
            errorMessageCode: 'APPLE_ACCOUNT_DELETED',
            data: { deletedId: id, activeAccountId: active?.id ?? null },
        });
    } catch (error) {
        return sendError(res, 500, {
            message: '删除账号失败',
            errorMessageCode: 'APPLE_ACCOUNT_DELETE_FAILED',
            error: error.message,
        });
    }
}

module.exports = {
    listAccountsHandler,
    createAccountHandler,
    switchAccountHandler,
    updateAccountHandler,
    deleteAccountHandler,
    readSessionState,
    invalidateSessionCache,
};

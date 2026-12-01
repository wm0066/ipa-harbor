// 多 Apple ID 账号管理
// ipatool 的会话状态全部位于 $HOME/.ipatool，因此通过给每个账号分配独立 HOME 实现隔离
const fs = require('fs');
const path = require('path');
const database = require('./database');

const DATA_ROOT = path.resolve(__dirname, '../data');
const ACCOUNTS_DIR = path.join(DATA_ROOT, 'accounts');
const ACTIVE_FILE = path.join(DATA_ROOT, '.active-apple-account.json');
const LEGACY_HOME_DIR = '.'; // 旧版单账号目录：data 根目录本身

let activeCache;

function ensureDirs() {
    for (const dir of [DATA_ROOT, ACCOUNTS_DIR]) {
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    }
}

/** 读取激活账号 { id, home }，同步返回，供 ipatool 执行前注入 HOME */
function readActive() {
    if (activeCache !== undefined) {
        return activeCache;
    }

    try {
        const parsed = JSON.parse(fs.readFileSync(ACTIVE_FILE, 'utf8'));
        const id = Number.parseInt(parsed?.id, 10);
        activeCache = Number.isInteger(id) && id > 0
            ? { id, home: parsed.home || LEGACY_HOME_DIR }
            : null;
    } catch {
        activeCache = null;
    }

    return activeCache;
}

function writeActive(id, homeDir) {
    ensureDirs();

    if (id == null) {
        activeCache = null;
        try {
            fs.unlinkSync(ACTIVE_FILE);
        } catch {
            /* 文件不存在时忽略 */
        }
        return;
    }

    activeCache = { id: Number(id), home: homeDir ?? LEGACY_HOME_DIR };
    fs.writeFileSync(ACTIVE_FILE, JSON.stringify(activeCache));
}

/** 账号 home 的绝对路径 */
function resolveHome(account) {
    const homeDir = account?.homeDir ?? LEGACY_HOME_DIR;
    return path.resolve(DATA_ROOT, homeDir);
}

/**
 * 当前激活账号的 HOME（同步）
 * 没有任何账号记录时回退到 data 根目录，保持旧版行为
 */
function getActiveHomeSync() {
    const active = readActive();
    if (!active) {
        return DATA_ROOT;
    }

    return path.resolve(DATA_ROOT, active.home);
}

async function getActiveAccount() {
    const active = readActive();
    if (!active) {
        return null;
    }

    const account = await database.getAppleAccount(active.id);
    if (!account) {
        writeActive(null);
        return null;
    }

    return account;
}

async function setActiveAccount(id) {
    const account = await database.getAppleAccount(id);
    if (!account) {
        throw new Error('账号不存在');
    }

    writeActive(account.id, account.homeDir);
    await database.touchAppleAccount(account.id);
    return account;
}

/**
 * 新建账号并准备隔离目录（目录名与账号 id 一致，便于排查）
 * 复用已有的 anisette 机器身份缓存，避免每个新账号都向 Apple 重新申请（可能遇到 503）
 */
async function createAccount({ email = null, label = null } = {}) {
    ensureDirs();

    // 先落库拿到 id，再按 id 建目录
    const id = await database.createAppleAccount({ email, label, homeDir: '' });
    const homeDir = `accounts/${id}`;
    const home = path.resolve(DATA_ROOT, homeDir);
    const ipatoolDir = path.join(home, '.ipatool');

    try {
        fs.mkdirSync(ipatoolDir, { recursive: true });

        const anisetteSource = path.join(DATA_ROOT, '.ipatool', 'anisette-v4');
        const anisetteTarget = path.join(ipatoolDir, 'anisette-v4');
        if (!fs.existsSync(anisetteTarget) && fs.existsSync(anisetteSource)) {
            fs.copyFileSync(anisetteSource, anisetteTarget);
            fs.chmodSync(anisetteTarget, 0o600);
        }

        // ipatool 会在 $HOME/.cache 下解压约 100MB 的模拟器资源（SAP / Unicorn），
        // 这份资源与账号无关，各账号共用一份即可，否则每个账号白占 100MB
        const cacheLink = path.join(home, '.cache');
        const sharedCache = path.join(DATA_ROOT, '.cache');
        if (!fs.existsSync(cacheLink) && fs.existsSync(sharedCache)) {
            fs.symlinkSync(sharedCache, cacheLink);
        }
    } catch (error) {
        console.warn('准备账号目录失败:', error.message);
    }

    await database.setAppleAccountHome(id, homeDir);
    return database.getAppleAccount(id);
}

/** 删除账号：清理会话目录并移除记录 */
async function deleteAccount(id) {
    const account = await database.getAppleAccount(id);
    if (!account) {
        return false;
    }

    // 旧版目录（data 根）同时存放 IPA 等数据，不能整目录删除，只清 ipatool 会话
    if (account.homeDir === LEGACY_HOME_DIR) {
        for (const name of ['account', 'cookies', 'anisette-v4']) {
            try {
                fs.rmSync(path.join(DATA_ROOT, '.ipatool', name), { force: true });
            } catch {
                /* 忽略 */
            }
        }
    } else {
        try {
            fs.rmSync(resolveHome(account), { recursive: true, force: true });
        } catch (error) {
            console.warn('删除账号目录失败:', error.message);
        }
    }

    await database.deleteAppleAccount(id);

    if (readActive()?.id === Number(id)) {
        const remaining = await database.listAppleAccounts();
        if (remaining.length > 0) {
            await setActiveAccount(remaining[0].id);
        } else {
            writeActive(null);
        }
    }

    return true;
}

/**
 * 启动时初始化：建目录 + 迁移旧版单账号 + 校正激活账号
 */
async function initAppleAccounts() {
    ensureDirs();

    let accounts = await database.listAppleAccounts();

    // 迁移：旧版把会话直接放在 data/.ipatool
    if (accounts.length === 0 && fs.existsSync(path.join(DATA_ROOT, '.ipatool'))) {
        const id = await database.createAppleAccount({
            email: null,
            label: '默认账号',
            homeDir: LEGACY_HOME_DIR,
        });
        writeActive(id, LEGACY_HOME_DIR);
        accounts = await database.listAppleAccounts();
        console.log(`已迁移旧版 Apple ID 会话为默认账号（id=${id}）`);
    }

    if (accounts.length === 0) {
        writeActive(null);
        return;
    }

    const active = readActive();
    const matched = accounts.find((account) => account.id === active?.id);

    if (matched) {
        writeActive(matched.id, matched.homeDir);
    } else {
        await setActiveAccount(accounts[0].id);
    }
}

module.exports = {
    DATA_ROOT,
    ACCOUNTS_DIR,
    LEGACY_HOME_DIR,
    resolveHome,
    getActiveHomeSync,
    getActiveAccount,
    setActiveAccount,
    createAccount,
    deleteAccount,
    initAppleAccounts,
};

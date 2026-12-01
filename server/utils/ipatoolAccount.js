const { execFile } = require('child_process');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { promisify } = require('util');
const { KEYCHAIN_PASSPHRASE } = require('../config/keychain');

const execFileAsync = promisify(execFile);
const KEYCHAIN_SERVICE = 'ipatool-auth.service';
const ACCOUNT_KEY = 'account';
const CACHE_TTL_MS = 60 * 1000;

/** 按 HOME 缓存账号信息，多账号各自独立 */
const accountCache = new Map();

function parseAccountPayload(payload) {
    if (!payload) {
        return null;
    }

    if (typeof payload === 'string') {
        return JSON.parse(payload);
    }

    if (Buffer.isBuffer(payload)) {
        return JSON.parse(payload.toString('utf8'));
    }

    return payload;
}

function normalizeKeyringItem(raw) {
    if (!raw || typeof raw !== 'object') {
        return null;
    }

    if (raw.email || raw.storeFront || raw.storefront) {
        return raw;
    }

    if (raw.Data !== undefined) {
        const data = raw.Data;
        if (typeof data === 'string') {
            return parseAccountPayload(Buffer.from(data, 'base64').toString('utf8'));
        }
        if (Buffer.isBuffer(data)) {
            return parseAccountPayload(data.toString('utf8'));
        }
        if (typeof data === 'object') {
            return normalizeKeyringItem(data);
        }
    }

    return null;
}

async function readAccountFromMacKeychain() {
    const { stdout } = await execFileAsync('security', [
        'find-generic-password',
        '-s', KEYCHAIN_SERVICE,
        '-a', ACCOUNT_KEY,
        '-w',
    ]);

    return normalizeKeyringItem(JSON.parse(stdout.trim()));
}

async function readAccountFromFileKeychain(homeDir) {
    const baseDir = homeDir || os.homedir();
    const accountPath = path.join(baseDir, '.ipatool', ACCOUNT_KEY);

    let encrypted;
    try {
        encrypted = await fs.readFile(accountPath, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') {
            return null;
        }
        throw error;
    }

    if (!KEYCHAIN_PASSPHRASE) {
        return null;
    }

    let compactDecrypt;
    try {
        ({ compactDecrypt } = require('jose'));
    } catch (error) {
        console.warn('读取 Linux keychain 需要 jose 依赖，请在 server 目录执行 npm install');
        return null;
    }

    const { plaintext } = await compactDecrypt(
        encrypted.trim(),
        new TextEncoder().encode(KEYCHAIN_PASSPHRASE)
    );
    const item = JSON.parse(new TextDecoder().decode(plaintext));

    return normalizeKeyringItem(item);
}

async function readIpatoolAccount(homeDir) {
    if (process.platform === 'darwin') {
        try {
            return await readAccountFromMacKeychain();
        } catch (error) {
            return null;
        }
    }

    try {
        return await readAccountFromFileKeychain(homeDir);
    } catch (error) {
        return null;
    }
}

/** 未指定时取当前激活账号的 HOME（延迟 require 避免循环依赖） */
function resolveHome(homeDir) {
    if (homeDir) {
        return homeDir;
    }

    try {
        return require('./appleAccounts').getActiveHomeSync();
    } catch {
        return os.homedir();
    }
}

async function getIpatoolAccount(homeDir) {
    const home = resolveHome(homeDir);
    const cached = accountCache.get(home);

    if (cached && Date.now() < cached.expiresAt) {
        return cached.data;
    }

    const account = await readIpatoolAccount(home);
    accountCache.set(home, {
        data: account,
        expiresAt: Date.now() + CACHE_TTL_MS,
    });

    return account;
}

/** 清空缓存；传入 homeDir 时只清该账号 */
function clearIpatoolAccountCache(homeDir) {
    if (homeDir) {
        accountCache.delete(homeDir);
        return;
    }

    accountCache.clear();
}

module.exports = {
    getIpatoolAccount,
    clearIpatoolAccountCache,
};

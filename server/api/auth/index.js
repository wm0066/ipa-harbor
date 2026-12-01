const express = require('express');
const router = express.Router();

const loginHandler = require('./login');
const infoHandler = require('./info');
const revokeHandler = require('./revoke');
const regionHandler = require('./region');
const {
    listAccountsHandler,
    createAccountHandler,
    switchAccountHandler,
    updateAccountHandler,
    deleteAccountHandler,
} = require('./accounts');

router.post('/login', loginHandler);
router.post('/info', infoHandler);
router.post('/revoke', revokeHandler);
router.post('/region', regionHandler);

// 多 Apple ID 账号管理
router.get('/accounts', listAccountsHandler);
router.post('/accounts', createAccountHandler);
router.post('/accounts/:id/switch', switchAccountHandler);
router.patch('/accounts/:id', updateAccountHandler);
router.delete('/accounts/:id', deleteAccountHandler);

module.exports = router;

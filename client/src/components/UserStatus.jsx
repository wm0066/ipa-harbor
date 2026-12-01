import React, { useCallback, useEffect, useState } from 'react';
import {
    Badge,
    Box,
    Button,
    Chip,
    Typography,
    Avatar,
    Stack,
    Menu,
    MenuItem,
    MenuButton,
    Dropdown,
    Divider,
    IconButton,
    Tooltip
} from '@mui/joy';
import { useNavigate } from 'react-router-dom';
import { useAppSession } from '../contexts/AppContext';
import {
    revokeAuth,
    getAppleAccounts,
    switchAppleAccount,
    deleteAppleAccount,
    isRateLimitError,
    resolveClientErrorMessage
} from '../utils/api';

import Swal from 'sweetalert2';
import LogoutIcon from '@mui/icons-material/Logout';
import PublicIcon from '@mui/icons-material/Public';
import AddIcon from '@mui/icons-material/Add';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import { useTranslation } from 'react-i18next';
import RegionSelector from './RegionSelector';

function UserStatus() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { user, isAuthenticated, loading, logout, setUser, refreshUser } = useAppSession();
    const [regionDialogOpen, setRegionDialogOpen] = useState(false);
    const [accounts, setAccounts] = useState([]);
    const [switching, setSwitching] = useState(false);

    const refreshAccounts = useCallback(async () => {
        try {
            const res = await getAppleAccounts();
            setAccounts(res?.data?.accounts || []);
        } catch {
            // 账号列表拉取失败不影响主流程
        }
    }, []);

    useEffect(() => {
        // 不依赖登录状态：当前账号未登录时同样需要账号列表，否则无法切回已登录的账号
        refreshAccounts();
    }, [isAuthenticated, refreshAccounts]);

    const handleLogout = async () => {
        try {
            const result = await Swal.fire({
                title: t('ui.confirmRevokeLogin'), // 确认撤销登录
                text: t('ui.confirmRevokeAppleId'), // 确定要撤销当前 Apple ID 的登录吗？
                icon: 'question',
                showCancelButton: true,
                confirmButtonText: t('ui.confirm'),
                cancelButtonText: t('ui.cancel')
            });

            if (result.isConfirmed) {
                try {
                    await revokeAuth();
                    logout();
                    await refreshAccounts();
                    Swal.fire({
                        icon: 'success',
                        title: t('ui.logoutSuccess'), // 退出成功
                        timer: 1500,
                        showConfirmButton: false
                    });
                } catch (error) {
                    if (isRateLimitError(error)) return;
                    Swal.fire({
                        icon: 'error',
                        title: t('ui.logoutFailed'), // 退出失败
                        text: resolveClientErrorMessage(error),
                        confirmButtonText: t('ui.confirm')
                    });
                    logout();
                }
            }
        } catch (error) {
            console.error('退出登录错误:', error);
        }
    };

    const handleLogin = () => {
        navigate('/apple-id');
    };

    const handleAddAccount = () => {
        navigate('/apple-id?add=1');
    };

    const handleSwitchAccount = async (account) => {
        if (account.isActive || switching) {
            return;
        }

        setSwitching(true);
        try {
            const res = await switchAppleAccount(account.id);
            const switched = res?.data;

            await refreshUser?.();

            if (switched && !switched.loggedIn) {
                // 目标账号还没登录过，跳到登录页完成登录
                await refreshAccounts();
                navigate(`/apple-id?account=${account.id}`);
                return;
            }

            await refreshAccounts();

            Swal.fire({
                icon: 'success',
                title: t('ui.appleIdSwitched'),
                text: switched?.email || account.email || '',
                timer: 1500,
                showConfirmButton: false
            });
        } catch (error) {
            if (isRateLimitError(error)) return;
            Swal.fire({
                icon: 'error',
                title: t('ui.appleIdSwitchFailed'),
                text: resolveClientErrorMessage(error),
                confirmButtonText: t('ui.confirm')
            });
        } finally {
            setSwitching(false);
        }
    };

    const handleDeleteAccount = async (account, event) => {
        event?.stopPropagation();
        event?.preventDefault();

        const result = await Swal.fire({
            title: t('ui.confirmDeleteAppleId'),
            text: t('ui.confirmDeleteAppleIdDetail', { email: account.email || account.label || '' }),
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: t('ui.delete'),
            cancelButtonText: t('ui.cancel'),
            confirmButtonColor: '#d33'
        });

        if (!result.isConfirmed) {
            return;
        }

        try {
            await deleteAppleAccount(account.id);
            await refreshUser?.();
            await refreshAccounts();
            Swal.fire({
                icon: 'success',
                title: t('ui.appleIdDeleted'),
                timer: 1500,
                showConfirmButton: false
            });
        } catch (error) {
            if (isRateLimitError(error)) return;
            Swal.fire({
                icon: 'error',
                title: t('ui.appleIdDeleteFailed'),
                text: resolveClientErrorMessage(error),
                confirmButtonText: t('ui.confirm')
            });
        }
    };

    const handleRegionSelect = () => {
        setRegionDialogOpen(true);
    };

    const handleRegionDialogClose = (updatedUserData) => {
        setRegionDialogOpen(false);
        if (updatedUserData) {
            setUser(updatedUserData);
        }
    };

    /**
     * 账号列表：已登录菜单与未登录下拉共用
     */
    const renderAccountList = () => {
        if (accounts.length === 0) {
            return null;
        }

        return (
            <>
                <MenuItem disabled sx={{ py: 0.5 }}>
                    <Stack direction="row" spacing={0.5} alignItems="center">
                        <SwapHorizIcon sx={{ fontSize: 16 }} />
                        <Typography level="body-xs" sx={{ color: 'text.tertiary' }}>
                            {t('ui.switchAppleId')}
                        </Typography>
                    </Stack>
                </MenuItem>

                {accounts.map((account) => (
                    <MenuItem
                        key={account.id}
                        onClick={() => handleSwitchAccount(account)}
                        selected={account.isActive}
                        sx={{ pr: 1 }}
                    >
                        <Stack
                            direction="row"
                            spacing={1}
                            alignItems="center"
                            sx={{ flex: 1, minWidth: 0 }}
                        >
                            <Typography
                                level="body-sm"
                                noWrap
                                sx={{ flex: 1, color: account.loggedIn ? 'text.primary' : 'text.tertiary' }}
                            >
                                {account.email || account.label || `#${account.id}`}
                            </Typography>

                            {account.isActive && (
                                <Chip size="sm" variant="soft" color="primary">
                                    {t('ui.currentAccount')}
                                </Chip>
                            )}

                            {!account.loggedIn && (
                                <Typography level="body-xs" sx={{ color: 'text.tertiary' }}>
                                    {t('ui.accountNotLoggedIn')}
                                </Typography>
                            )}
                        </Stack>

                        <Tooltip title={t('ui.delete')} size="sm">
                            <IconButton
                                size="sm"
                                variant="plain"
                                color="neutral"
                                sx={{ ml: 0.5 }}
                                onClick={(event) => handleDeleteAccount(account, event)}
                            >
                                <DeleteOutlineIcon sx={{ fontSize: 16 }} />
                            </IconButton>
                        </Tooltip>
                    </MenuItem>
                ))}
            </>
        );
    };

    if (loading) {
        return (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                {/* <Typography level="body-sm">加载中...</Typography> */}
                <Typography level="body-sm">{t('ui.loading')}</Typography>
            </Box>
        );
    }

    if (!isAuthenticated || !user) {
        // 当前账号未登录、但库里还有其他 Apple ID 时保留切换入口，
        // 否则用户只能重新走一遍登录，切不回原本已登录的账号。
        if (accounts.length > 0) {
            return (
                <Dropdown>
                    <MenuButton variant="outlined" size="sm" color="danger">
                        {t('ui.needAppleIdLogin')}
                    </MenuButton>
                    <Menu placement="bottom-end" sx={{ minWidth: 240 }}>
                        {renderAccountList()}
                        <Divider />
                        <MenuItem onClick={handleAddAccount}>
                            <AddIcon />
                            {t('ui.addAppleId')}
                        </MenuItem>
                    </Menu>
                </Dropdown>
            );
        }

        return (
            <Badge color="danger" size="md">
                <Button variant="outlined" size="sm" color="danger" onClick={handleLogin}>
                    {/* Apple ID 登录 */}
                    {t('ui.needAppleIdLogin')}
                </Button>
            </Badge>
        );
    }

    return (
        <Dropdown>
            <MenuButton
                variant="plain"
                size="sm"
                sx={{
                    p: 0,
                    borderRadius: '50%',
                    overflow: 'hidden',
                }}
            >
                <Avatar size="sm" sx={{ bgcolor: 'primary.500', color: 'white' }}>
                    {user.name ? user.name.charAt(0).toUpperCase() : 'U'}
                </Avatar>
            </MenuButton>

            <Menu placement="bottom-end" sx={{ minWidth: 240 }}>
                {/* <MenuItem disabled>当前 Apple ID 已登录</MenuItem> */}
                <MenuItem disabled>{t('ui.currentAppleIdLoggedIn')}</MenuItem>
                <MenuItem disabled>
                    <Stack spacing={0.3}>
                        <Typography level="body-sm" fontWeight="md">
                            {/* {user.name || '未知用户'} */}
                            {user.name || t('ui.unknownUser')}
                        </Typography>
                        <Typography level="body-xs" sx={{ color: 'text.tertiary' }}>
                            {/* {user.email || '未知邮箱'} */}
                            {user.email || t('ui.unknownEmail')}
                        </Typography>
                    </Stack>
                </MenuItem>

                <Divider />

                {/* 多 Apple ID：账号列表与切换 */}
                {renderAccountList()}

                <MenuItem onClick={handleAddAccount}>
                    <AddIcon />
                    {t('ui.addAppleId')}
                </MenuItem>

                <Divider />

                <MenuItem onClick={handleRegionSelect}>
                    <PublicIcon />
                    <Stack direction="column" spacing={0.3}>
                        <Typography level="body-sm">
                            {t('ui.specifyRegion')}
                        </Typography>
                        {user.region && (
                            <Typography level="body-xs" sx={{ color: 'text.tertiary' }}>
                                {t('ui.currentRegion', { region: user.region.toUpperCase() })}
                                {user.regionSource === 'manual' && (
                                    <> · {t('ui.manualRegionOverride')}</>
                                )}
                            </Typography>
                        )}
                    </Stack>
                </MenuItem>

                <Divider />

                <MenuItem onClick={handleLogout} color="danger">
                    <LogoutIcon />
                    {/* 撤销登录 */}
                    {t('ui.revokeLogin')}
                </MenuItem>
            </Menu>

            <RegionSelector
                open={regionDialogOpen}
                onClose={handleRegionDialogClose}
                currentRegion={user?.region}
                storeRegion={user?.storeRegion}
                regionSource={user?.regionSource}
            />
        </Dropdown>
    );
}

export default React.memo(UserStatus);

import { unlink } from 'node:fs/promises';
import path from 'node:path';
import {
  LoginQRCallbackEventType,
  Zalo,
  type API,
  type LoginQRCallbackEvent,
} from 'zca-js';

interface CapturedCredentials {
  cookie: unknown;
  imei: string;
  userAgent: string;
}

interface GroupRow {
  groupId: string;
  name: string;
}

const GROUP_INFO_BATCH_SIZE = 20;

function printGroupTable(rows: GroupRow[]): void {
  const idHeader = 'Group ID';
  const nameHeader = 'Tên nhóm';

  const idWidth = Math.max(
    idHeader.length,
    ...rows.map((r) => r.groupId.length),
  );
  const nameWidth = Math.max(
    nameHeader.length,
    ...rows.map((r) => r.name.length),
  );

  const separator = `+${'-'.repeat(idWidth + 2)}+${'-'.repeat(nameWidth + 2)}+`;
  const formatRow = (id: string, name: string): string =>
    `| ${id.padEnd(idWidth)} | ${name.padEnd(nameWidth)} |`;

  console.log(separator);
  console.log(formatRow(idHeader, nameHeader));
  console.log(separator);
  for (const row of rows) {
    console.log(formatRow(row.groupId, row.name));
  }
  console.log(separator);
}

async function fetchAllGroupRows(api: API): Promise<GroupRow[]> {
  const allGroups = await api.getAllGroups();
  const groupIds = Object.keys(allGroups.gridVerMap ?? {});

  if (groupIds.length === 0) {
    return [];
  }

  const nameById = new Map<string, string>();

  for (let i = 0; i < groupIds.length; i += GROUP_INFO_BATCH_SIZE) {
    const batch = groupIds.slice(i, i + GROUP_INFO_BATCH_SIZE);
    try {
      const infoRes = await api.getGroupInfo(batch);
      for (const [id, info] of Object.entries(infoRes.gridInfoMap ?? {})) {
        if (info && typeof info.name === 'string' && info.name.trim()) {
          nameById.set(id, info.name.trim());
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[Cảnh báo] Không thể lấy tên cho batch nhóm ${i + 1}-${i + batch.length}: ${message}`,
      );
    }

    if (i + GROUP_INFO_BATCH_SIZE < groupIds.length) {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }

  return groupIds
    .map((groupId) => ({
      groupId,
      name: nameById.get(groupId) ?? '(Không rõ tên nhóm)',
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'));
}

async function main(): Promise<void> {
  const qrPath = path.resolve(process.cwd(), 'qr.png');
  let captured: CapturedCredentials | null = null;

  console.log('============================================================');
  console.log('  NotiShopee - Zalo Clone Setup CLI (loginQR)');
  console.log('============================================================');
  console.log('Đang tạo mã QR đăng nhập Zalo...');

  const zalo = new Zalo({
    selfListen: false,
    checkUpdate: false,
    logging: false,
  });

  try {
    const api = await zalo.loginQR(
      { qrPath },
      (event: LoginQRCallbackEvent) => {
        switch (event.type) {
          case LoginQRCallbackEventType.QRCodeGenerated: {
            void event.actions
              .saveToFile(qrPath)
              .then(() => {
                console.log(`\n[1] Đã lưu mã QR tại: ${qrPath}`);
                console.log(
                  '    Hãy mở file ảnh qr.png và dùng ứng dụng Zalo (nick clone) quét mã QR.',
                );
              })
              .catch((saveErr) => {
                console.error('Không thể lưu file qr.png:', saveErr);
              });
            break;
          }
          case LoginQRCallbackEventType.QRCodeScanned: {
            console.log(
              `\n[2] Đã quét QR bởi "${event.data.display_name}". Hãy bấm "Đăng nhập" trên điện thoại để xác nhận...`,
            );
            break;
          }
          case LoginQRCallbackEventType.QRCodeExpired: {
            console.log('\n[!] Mã QR đã hết hạn. Đang tự động tạo mã QR mới...');
            event.actions.retry();
            break;
          }
          case LoginQRCallbackEventType.QRCodeDeclined: {
            console.error('\n[x] Bạn đã từ chối đăng nhập trên điện thoại.');
            event.actions.abort();
            break;
          }
          case LoginQRCallbackEventType.GotLoginInfo: {
            captured = {
              cookie: event.data.cookie,
              imei: event.data.imei,
              userAgent: event.data.userAgent,
            };
            break;
          }
        }
      },
    );

    if (!captured) {
      const ctx = api.getContext();
      const serializedJar = api.getCookie().toJSON();
      captured = {
        cookie: serializedJar?.cookies ?? [],
        imei: ctx.imei,
        userAgent: ctx.userAgent,
      };
    }

    const credentialsB64 = Buffer.from(
      JSON.stringify(captured),
      'utf8',
    ).toString('base64');

    console.log('\n[3] Đăng nhập Zalo thành công! UID:', api.getOwnId());
    console.log('\n---------------- COPY VÀO FILE .env ----------------');
    console.log(`ZALO_CREDENTIALS_B64=${credentialsB64}`);
    console.log('----------------------------------------------------\n');

    console.log('[4] Đang lấy danh sách nhóm Zalo...');
    const groups = await fetchAllGroupRows(api);

    if (groups.length === 0) {
      console.log('Tài khoản này hiện chưa tham gia nhóm Zalo nào.');
    } else {
      console.log(`Tìm thấy ${groups.length} nhóm:\n`);
      printGroupTable(groups);
      console.log(
        '\nHãy copy Group ID của nhóm nhận thông báo và dán vào biến ZALO_GROUP_ID trong file .env.',
      );
    }

    process.exitCode = 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`\n[LỖI] Thiết lập Zalo thất bại: ${message}`);
    process.exitCode = 1;
  } finally {
    try {
      await unlink(qrPath);
    } catch {
      // Ignore if qr.png was not created or already removed
    }
    process.exit(process.exitCode ?? 0);
  }
}

void main();

<?php
declare(strict_types=1);

/**
 * GP Interior - PHP + JSON Storage API
 * Persists Updates (data/reels.json), Gallery (data/gallery.json),
 * and uploaded image assets (images/update_post/, images/gallery/)
 * without any database server.
 */

ini_set('display_errors', '0');
error_reporting(E_ALL);

define('GP_ROOT_DIR', dirname(__DIR__));
define('GP_DATA_DIR', GP_ROOT_DIR . DIRECTORY_SEPARATOR . 'data');
define('GP_REELS_FILE', GP_DATA_DIR . DIRECTORY_SEPARATOR . 'reels.json');
define('GP_GALLERY_FILE', GP_DATA_DIR . DIRECTORY_SEPARATOR . 'gallery.json');
define('GP_ACCESS_FILE', __DIR__ . DIRECTORY_SEPARATOR . 'admin-access.json');
define('GP_MAX_UPLOAD_BYTES', 10 * 1024 * 1024); // 10 MB

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');
header('X-Content-Type-Options: nosniff');

function gp_is_https(): bool
{
    if (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off') {
        return true;
    }
    if (isset($_SERVER['SERVER_PORT']) && (int) $_SERVER['SERVER_PORT'] === 443) {
        return true;
    }
    if (!empty($_SERVER['HTTP_X_FORWARDED_PROTO']) && strtolower((string) $_SERVER['HTTP_X_FORWARDED_PROTO']) === 'https') {
        return true;
    }
    return false;
}

function gp_json_response(int $status, array $payload): void
{
    http_response_code($status);
    $payload['php'] = true;
    $encoded = json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    if ($encoded === false) {
        http_response_code(500);
        echo '{"ok":false,"php":true,"error":"JSON encoding error."}';
        exit;
    }
    echo $encoded;
    exit;
}

function gp_start_session(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }
    session_name('GP_ADMIN_SESS');
    session_set_cookie_params([
        'lifetime' => 0,
        'path' => '/',
        'httponly' => true,
        'secure' => gp_is_https(),
        'samesite' => 'Lax',
    ]);
    session_start();
}

function gp_is_authenticated(): bool
{
    return !empty($_SESSION['gp_admin_authenticated']) && $_SESSION['gp_admin_authenticated'] === true;
}

function gp_require_post(): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
        gp_json_response(405, ['ok' => false, 'error' => 'Method not allowed. Use POST.']);
    }
}

function gp_require_auth(): void
{
    if (!gp_is_authenticated()) {
        gp_json_response(401, ['ok' => false, 'authenticated' => false, 'error' => 'Session expired. Please sign in again.']);
    }
}

function gp_require_csrf(): void
{
    $headerToken = (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
    $sessionToken = (string) ($_SESSION['gp_csrf_token'] ?? '');
    if ($headerToken === '' || $sessionToken === '' || !hash_equals($sessionToken, $headerToken)) {
        gp_json_response(403, ['ok' => false, 'error' => 'Security token mismatch. Refresh and sign in again.']);
    }
}

function gp_parse_ini_size(string $val): int
{
    $val = trim($val);
    if ($val === '' || $val === '-1') {
        return 0;
    }
    $unit = strtolower(substr($val, -1));
    $num = (float) $val;
    switch ($unit) {
        case 'g':
            return (int) ($num * 1024 * 1024 * 1024);
        case 'm':
            return (int) ($num * 1024 * 1024);
        case 'k':
            return (int) ($num * 1024);
        default:
            return (int) $num;
    }
}

function gp_read_json_body(): array
{
    $raw = file_get_contents('php://input');
    if ($raw === false || trim($raw) === '') {
        $contentLength = (int) ($_SERVER['CONTENT_LENGTH'] ?? 0);
        $postMax = gp_parse_ini_size((string) ini_get('post_max_size'));
        if ($postMax > 0 && $contentLength > $postMax) {
            gp_json_response(413, ['ok' => false, 'error' => 'Request exceeds server post_max_size limit.']);
        }
        gp_json_response(400, ['ok' => false, 'error' => 'Empty request body.']);
    }

    $decoded = json_decode($raw, true);
    if (!is_array($decoded)) {
        gp_json_response(400, ['ok' => false, 'error' => 'Invalid JSON payload.']);
    }
    return $decoded;
}

function gp_ensure_dir(string $dir): bool
{
    if (is_dir($dir)) {
        return is_writable($dir);
    }
    return @mkdir($dir, 0755, true) && is_writable($dir);
}

function gp_read_json_array_file(string $path): array
{
    if (!is_file($path)) {
        return [];
    }
    $lockPath = $path . '.lock';
    $lockFp = @fopen($lockPath, 'c+');
    if ($lockFp) {
        @flock($lockFp, LOCK_SH);
    }
    $raw = @file_get_contents($path);
    if ($lockFp) {
        @flock($lockFp, LOCK_UN);
        @fclose($lockFp);
    }
    if ($raw === false || trim($raw) === '') {
        return [];
    }
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : [];
}

function gp_write_json_array_atomic(string $path, array $data): array
{
    if (!gp_ensure_dir(dirname($path))) {
        gp_json_response(500, ['ok' => false, 'error' => 'Data directory is not writable on the server.']);
    }

    $lockPath = $path . '.lock';
    $lockFp = @fopen($lockPath, 'c+');
    if (!$lockFp || !@flock($lockFp, LOCK_EX)) {
        if ($lockFp) {
            @fclose($lockFp);
        }
        gp_json_response(500, ['ok' => false, 'error' => 'Could not acquire file lock to save JSON data.']);
    }

    $previous = [];
    if (is_file($path)) {
        $prevRaw = @file_get_contents($path);
        if ($prevRaw !== false) {
            $prevDecoded = json_decode($prevRaw, true);
            if (is_array($prevDecoded)) {
                $previous = $prevDecoded;
            }
        }
    }

    $jsonText = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    if ($jsonText === false) {
        @flock($lockFp, LOCK_UN);
        @fclose($lockFp);
        gp_json_response(500, ['ok' => false, 'error' => 'Failed to encode JSON output.']);
    }
    $jsonText .= "\n";

    $tmpPath = $path . '.tmp.' . bin2hex(random_bytes(4));
    $written = @file_put_contents($tmpPath, $jsonText, LOCK_EX);
    if ($written === false) {
        @unlink($tmpPath);
        @flock($lockFp, LOCK_UN);
        @fclose($lockFp);
        gp_json_response(500, ['ok' => false, 'error' => 'Failed to write temporary JSON file. Check folder permissions.']);
    }

    if (!@rename($tmpPath, $path)) {
        if (!@copy($tmpPath, $path)) {
            @unlink($tmpPath);
            @flock($lockFp, LOCK_UN);
            @fclose($lockFp);
            gp_json_response(500, ['ok' => false, 'error' => 'Failed to update target JSON file. Check file permissions.']);
        }
        @unlink($tmpPath);
    }

    @flock($lockFp, LOCK_UN);
    @fclose($lockFp);
    return $previous;
}

function gp_sanitize_text($value, string $fallback = '', int $maxLen = 120): string
{
    if (!is_string($value)) {
        return $fallback;
    }
    $clean = preg_replace('/[\x00-\x1F\x7F]/u', '', $value);
    $clean = trim((string) $clean);
    if ($clean === '') {
        return $fallback;
    }
    if (function_exists('mb_substr')) {
        return mb_substr($clean, 0, $maxLen, 'UTF-8');
    }
    return substr($clean, 0, $maxLen);
}

function gp_sanitize_url($value): string
{
    if (!is_string($value)) {
        return '';
    }
    $trimmed = trim($value);
    if ($trimmed === '' || preg_match('/^(javascript|data|vbscript):/i', $trimmed)) {
        return '';
    }
    if (!preg_match('/^https?:\/\//i', $trimmed)) {
        $trimmed = 'https://' . $trimmed;
    }
    if (strlen($trimmed) > 2048) {
        return '';
    }
    $parts = @parse_url($trimmed);
    if (!is_array($parts) || empty($parts['scheme']) || empty($parts['host'])) {
        return '';
    }
    $scheme = strtolower((string) $parts['scheme']);
    if ($scheme !== 'http' && $scheme !== 'https') {
        return '';
    }
    return $trimmed;
}

function gp_sanitize_image_ref($value): string
{
    if (!is_string($value)) {
        return '';
    }
    $trimmed = trim(str_replace('\\', '/', $value));
    if ($trimmed === '' || preg_match('/^(javascript|vbscript):/i', $trimmed)) {
        return '';
    }
    if (preg_match('/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+\/=]+$/i', $trimmed)) {
        return $trimmed;
    }
    if (preg_match('/^data:/i', $trimmed)) {
        return '';
    }
    if (preg_match('/^https?:\/\//i', $trimmed)) {
        return gp_sanitize_url($trimmed);
    }
    $trimmed = ltrim($trimmed, '/');
    if (strpos($trimmed, '..') !== false || preg_match('/[\x00-\x1F\x7F]/', $trimmed)) {
        return '';
    }
    return $trimmed;
}

function gp_detect_social_type(string $url, $explicitType): string
{
    if ($explicitType === 'post' || $explicitType === 'reel') {
        return $explicitType;
    }
    $parts = @parse_url($url);
    $host = strtolower((string) ($parts['host'] ?? ''));
    if ($host === 'instagram.com' || $host === 'www.instagram.com' || $host === 'm.instagram.com') {
        $path = strtolower((string) ($parts['path'] ?? ''));
        $segs = array_values(array_filter(explode('/', $path), 'strlen'));
        foreach ($segs as $i => $seg) {
            if (($seg === 'reel' || $seg === 'reels' || $seg === 'tv') && isset($segs[$i + 1])) {
                return 'reel';
            }
            if ($seg === 'p' && isset($segs[$i + 1])) {
                return 'post';
            }
        }
    }
    return 'post';
}

function gp_sort_canonical(array $wrapped): array
{
    usort($wrapped, function (array $a, array $b): int {
        $aHas = isset($a['item']['sortOrder']) && is_numeric($a['item']['sortOrder']);
        $bHas = isset($b['item']['sortOrder']) && is_numeric($b['item']['sortOrder']);
        if ($aHas && $bHas && (int) $a['item']['sortOrder'] !== (int) $b['item']['sortOrder']) {
            return (int) $a['item']['sortOrder'] <=> (int) $b['item']['sortOrder'];
        }
        if ($aHas !== $bHas) {
            return $aHas ? -1 : 1;
        }
        $aTs = !empty($a['item']['createdAt']) ? strtotime((string) $a['item']['createdAt']) : false;
        $bTs = !empty($b['item']['createdAt']) ? strtotime((string) $b['item']['createdAt']) : false;
        if ($aTs !== false && $bTs !== false && $bTs !== $aTs) {
            return $bTs <=> $aTs;
        }
        return $a['idx'] <=> $b['idx'];
    });
    return array_map(function (array $w): array {
        return $w['item'];
    }, $wrapped);
}

function gp_normalize_reels_array(array $raw): array
{
    $today = date('Y-m-d');
    $nowIso = gmdate('Y-m-d\TH:i:s.000\Z');
    $seen = [];
    $wrapped = [];

    foreach (array_values($raw) as $idx => $entry) {
        if (!is_array($entry)) {
            continue;
        }

        $imgRef = gp_sanitize_image_ref($entry['image'] ?? '');
        $id = gp_sanitize_text($entry['id'] ?? '', 'ig-' . str_pad((string) ($idx + 1), 3, '0', STR_PAD_LEFT), 64);
        if (isset($seen[$id])) {
            $id .= '-' . ($idx + 1);
        }
        $seen[$id] = true;

        $sortOrder = (isset($entry['sortOrder']) && is_numeric($entry['sortOrder'])) ? (int) $entry['sortOrder'] : null;
        $createdAt = gp_sanitize_text($entry['createdAt'] ?? '', $nowIso, 40);
        $date = gp_sanitize_text($entry['date'] ?? '', $today, 20);
        $published = array_key_exists('published', $entry) ? (bool) $entry['published'] : true;
        $title = gp_sanitize_text($entry['title'] ?? '', '', 120);

        if ($imgRef !== '') {
            $linkUrl = gp_sanitize_url($entry['url'] ?? '');
            if ($linkUrl === '') {
                $linkUrl = 'https://www.instagram.com/gp_interiors_pondy/';
            }
            $wrapped[] = [
                'idx' => $idx,
                'item' => [
                    'id' => $id,
                    'url' => $linkUrl,
                    'image' => $imgRef,
                    'type' => 'post',
                    'title' => $title,
                    'date' => $date,
                    'published' => $published,
                    'sortOrder' => $sortOrder,
                    'createdAt' => $createdAt,
                ],
            ];
            continue;
        }

        $cleanUrl = gp_sanitize_url($entry['url'] ?? '');
        if ($cleanUrl === '') {
            continue;
        }
        $type = gp_detect_social_type($cleanUrl, $entry['type'] ?? null);
        $wrapped[] = [
            'idx' => $idx,
            'item' => [
                'id' => $id,
                'url' => $cleanUrl,
                'type' => $type,
                'title' => $title,
                'date' => $date,
                'published' => $published,
                'sortOrder' => $sortOrder,
                'createdAt' => $createdAt,
            ],
        ];
    }

    $sorted = gp_sort_canonical($wrapped);
    foreach ($sorted as $i => &$item) {
        $item['sortOrder'] = $i + 1;
        if (empty($item['createdAt'])) {
            $item['createdAt'] = $nowIso;
        }
    }
    unset($item);
    return $sorted;
}

function gp_normalize_gallery_array(array $raw): array
{
    $today = date('Y-m-d');
    $nowIso = gmdate('Y-m-d\TH:i:s.000\Z');
    $seen = [];
    $wrapped = [];

    foreach (array_values($raw) as $idx => $entry) {
        if (!is_array($entry)) {
            continue;
        }
        $imgRef = gp_sanitize_image_ref($entry['image'] ?? '');
        if ($imgRef === '') {
            continue;
        }
        $id = gp_sanitize_text($entry['id'] ?? '', 'gal-' . str_pad((string) ($idx + 1), 3, '0', STR_PAD_LEFT), 64);
        if (isset($seen[$id])) {
            $id .= '-' . ($idx + 1);
        }
        $seen[$id] = true;

        $wrapped[] = [
            'idx' => $idx,
            'item' => [
                'id' => $id,
                'image' => $imgRef,
                'title' => gp_sanitize_text($entry['title'] ?? '', 'GP Interior Design', 120),
                'category' => gp_sanitize_text($entry['category'] ?? '', 'Interior Showcase', 60),
                'date' => gp_sanitize_text($entry['date'] ?? '', $today, 20),
                'published' => array_key_exists('published', $entry) ? (bool) $entry['published'] : true,
                'sortOrder' => (isset($entry['sortOrder']) && is_numeric($entry['sortOrder'])) ? (int) $entry['sortOrder'] : null,
                'createdAt' => gp_sanitize_text($entry['createdAt'] ?? '', $nowIso, 40),
            ],
        ];
    }

    $sorted = gp_sort_canonical($wrapped);
    foreach ($sorted as $i => &$item) {
        $item['sortOrder'] = $i + 1;
        if (empty($item['createdAt'])) {
            $item['createdAt'] = $nowIso;
        }
    }
    unset($item);
    return $sorted;
}

function gp_cleanup_orphaned_images(array $oldItems, array $newItems, string $otherJsonFile, string $subdir): void
{
    $prefix = 'images/' . $subdir . '/';
    $baseReal = realpath(GP_ROOT_DIR . DIRECTORY_SEPARATOR . 'images' . DIRECTORY_SEPARATOR . $subdir);
    if ($baseReal === false) {
        return;
    }

    $active = [];
    foreach ($newItems as $item) {
        if (!empty($item['image']) && is_string($item['image'])) {
            $active[$item['image']] = true;
        }
    }
    foreach (gp_read_json_array_file($otherJsonFile) as $item) {
        if (!empty($item['image']) && is_string($item['image'])) {
            $active[$item['image']] = true;
        }
    }

    foreach ($oldItems as $item) {
        if (empty($item['image']) || !is_string($item['image'])) {
            continue;
        }
        $rel = ltrim(str_replace('\\', '/', $item['image']), '/');
        if (strpos($rel, $prefix) !== 0) {
            continue;
        }
        if (isset($active[$rel])) {
            continue;
        }
        $candidate = realpath(GP_ROOT_DIR . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $rel));
        if ($candidate !== false && is_file($candidate) && strpos($candidate, $baseReal . DIRECTORY_SEPARATOR) === 0) {
            @unlink($candidate);
        }
    }
}

function gp_verify_admin_credentials(string $email, string $password): bool
{
    if (!is_file(GP_ACCESS_FILE)) {
        gp_json_response(500, ['ok' => false, 'error' => 'Admin access configuration missing.']);
    }
    $cfgRaw = @file_get_contents(GP_ACCESS_FILE);
    $cfg = $cfgRaw !== false ? json_decode($cfgRaw, true) : null;
    if (!is_array($cfg) || empty($cfg['salt']) || empty($cfg['hash'])) {
        gp_json_response(500, ['ok' => false, 'error' => 'Invalid admin access configuration.']);
    }

    $expectedEmail = strtolower(trim((string) ($cfg['email'] ?? 'gpinterior@admin.com')));
    if (strtolower(trim($email)) !== $expectedEmail) {
        return false;
    }

    $saltBin = @hex2bin((string) $cfg['salt']);
    if ($saltBin === false) {
        return false;
    }
    $iterations = max(1000, (int) ($cfg['iterations'] ?? 100000));
    $derivedHex = bin2hex(hash_pbkdf2('sha256', $password, $saltBin, $iterations, 32, true));
    return hash_equals(strtolower((string) $cfg['hash']), $derivedHex);
}

/* ==================== Route Actions ==================== */

gp_start_session();
$action = (string) ($_GET['action'] ?? 'session');

switch ($action) {
    case 'session':
        $auth = gp_is_authenticated();
        if ($auth && empty($_SESSION['gp_csrf_token'])) {
            $_SESSION['gp_csrf_token'] = bin2hex(random_bytes(32));
        }
        gp_json_response(200, [
            'ok' => true,
            'authenticated' => $auth,
            'email' => $auth ? (string) ($_SESSION['gp_admin_email'] ?? '') : null,
            'csrfToken' => $auth ? (string) $_SESSION['gp_csrf_token'] : null,
            'storage' => [
                'dataWritable' => is_dir(GP_DATA_DIR) ? is_writable(GP_DATA_DIR) : is_writable(GP_ROOT_DIR),
                'reelsWritable' => is_file(GP_REELS_FILE) ? is_writable(GP_REELS_FILE) : (is_dir(GP_DATA_DIR) && is_writable(GP_DATA_DIR)),
                'galleryWritable' => is_file(GP_GALLERY_FILE) ? is_writable(GP_GALLERY_FILE) : (is_dir(GP_DATA_DIR) && is_writable(GP_DATA_DIR)),
                'imagesWritable' => is_writable(GP_ROOT_DIR . DIRECTORY_SEPARATOR . 'images'),
            ],
        ]);
        break;

    case 'login':
        gp_require_post();
        $now = time();
        $lockUntil = (int) ($_SESSION['gp_lock_until'] ?? 0);
        if ($now < $lockUntil) {
            gp_json_response(429, ['ok' => false, 'error' => 'Too many attempts. Try again shortly.']);
        }

        $body = gp_read_json_body();
        $email = trim((string) ($body['email'] ?? ''));
        $password = (string) ($body['password'] ?? '');
        if ($email === '' || $password === '') {
            gp_json_response(400, ['ok' => false, 'error' => 'Enter email and password.']);
        }

        if (!gp_verify_admin_credentials($email, $password)) {
            $attempts = (int) ($_SESSION['gp_failed_attempts'] ?? 0) + 1;
            if ($attempts >= 5) {
                $_SESSION['gp_lock_until'] = $now + 60;
                $_SESSION['gp_failed_attempts'] = 0;
            } else {
                $_SESSION['gp_failed_attempts'] = $attempts;
            }
            gp_json_response(401, ['ok' => false, 'error' => 'Invalid email or password.']);
        }

        session_regenerate_id(true);
        $_SESSION['gp_failed_attempts'] = 0;
        $_SESSION['gp_lock_until'] = 0;
        $_SESSION['gp_admin_authenticated'] = true;
        $_SESSION['gp_admin_email'] = strtolower($email);
        $_SESSION['gp_csrf_token'] = bin2hex(random_bytes(32));

        gp_json_response(200, [
            'ok' => true,
            'authenticated' => true,
            'email' => $_SESSION['gp_admin_email'],
            'csrfToken' => $_SESSION['gp_csrf_token'],
        ]);
        break;

    case 'logout':
        gp_require_post();
        $_SESSION = [];
        if (ini_get('session.use_cookies')) {
            $params = session_get_cookie_params();
            setcookie(
                session_name(),
                '',
                time() - 42000,
                $params['path'],
                $params['domain'],
                $params['secure'],
                $params['httponly']
            );
        }
        session_destroy();
        gp_json_response(200, ['ok' => true, 'authenticated' => false]);
        break;

    case 'get_reels':
        gp_require_auth();
        $items = gp_normalize_reels_array(gp_read_json_array_file(GP_REELS_FILE));
        gp_json_response(200, ['ok' => true, 'items' => $items]);
        break;

    case 'get_gallery':
        gp_require_auth();
        $items = gp_normalize_gallery_array(gp_read_json_array_file(GP_GALLERY_FILE));
        gp_json_response(200, ['ok' => true, 'items' => $items]);
        break;

    case 'save_reels':
        gp_require_post();
        gp_require_auth();
        gp_require_csrf();
        $body = gp_read_json_body();
        if (!isset($body['items']) || !is_array($body['items'])) {
            gp_json_response(400, ['ok' => false, 'error' => 'Invalid reels array payload.']);
        }
        $normalized = gp_normalize_reels_array($body['items']);
        $previous = gp_write_json_array_atomic(GP_REELS_FILE, $normalized);
        gp_cleanup_orphaned_images($previous, $normalized, GP_GALLERY_FILE, 'update_post');
        gp_json_response(200, ['ok' => true, 'items' => $normalized, 'count' => count($normalized)]);
        break;

    case 'save_gallery':
        gp_require_post();
        gp_require_auth();
        gp_require_csrf();
        $body = gp_read_json_body();
        if (!isset($body['items']) || !is_array($body['items'])) {
            gp_json_response(400, ['ok' => false, 'error' => 'Invalid gallery array payload.']);
        }
        $normalized = gp_normalize_gallery_array($body['items']);
        $previous = gp_write_json_array_atomic(GP_GALLERY_FILE, $normalized);
        gp_cleanup_orphaned_images($previous, $normalized, GP_REELS_FILE, 'gallery');
        gp_json_response(200, ['ok' => true, 'items' => $normalized, 'count' => count($normalized)]);
        break;

    case 'upload_image':
        gp_require_post();
        gp_require_auth();
        gp_require_csrf();

        if (empty($_FILES['image']) && empty($_POST)) {
            $contentLength = (int) ($_SERVER['CONTENT_LENGTH'] ?? 0);
            $postMax = gp_parse_ini_size((string) ini_get('post_max_size'));
            if ($postMax > 0 && $contentLength > $postMax) {
                gp_json_response(413, ['ok' => false, 'error' => 'Uploaded image exceeds server post_max_size limit.']);
            }
        }

        $folder = (string) ($_POST['folder'] ?? '');
        if ($folder !== 'gallery' && $folder !== 'update_post') {
            gp_json_response(400, ['ok' => false, 'error' => 'Invalid target upload folder.']);
        }

        if (empty($_FILES['image']) || !is_array($_FILES['image'])) {
            gp_json_response(400, ['ok' => false, 'error' => 'No image file received.']);
        }

        $file = $_FILES['image'];
        $errCode = (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE);
        if ($errCode !== UPLOAD_ERR_OK) {
            $msg = $errCode === UPLOAD_ERR_INI_SIZE || $errCode === UPLOAD_ERR_FORM_SIZE
                ? 'Image file is larger than allowed server upload limit.'
                : 'Image upload failed (code ' . $errCode . ').';
            gp_json_response(400, ['ok' => false, 'error' => $msg]);
        }

        $tmpPath = (string) ($file['tmp_name'] ?? '');
        $size = (int) ($file['size'] ?? 0);
        if ($tmpPath === '' || !is_uploaded_file($tmpPath) || $size <= 0 || $size > GP_MAX_UPLOAD_BYTES) {
            gp_json_response(400, ['ok' => false, 'error' => 'Invalid or oversized image file (max 10 MB).']);
        }

        $mime = '';
        if (function_exists('finfo_open')) {
            $finfo = finfo_open(FILEINFO_MIME_TYPE);
            if ($finfo) {
                $mime = (string) finfo_file($finfo, $tmpPath);
                finfo_close($finfo);
            }
        }
        $imgInfo = @getimagesize($tmpPath);
        if ($imgInfo === false || empty($imgInfo['mime'])) {
            gp_json_response(400, ['ok' => false, 'error' => 'File is not a valid image.']);
        }
        if ($mime === '') {
            $mime = (string) $imgInfo['mime'];
        }

        $mimeExtMap = [
            'image/jpeg' => 'jpg',
            'image/pjpeg' => 'jpg',
            'image/png' => 'png',
            'image/webp' => 'webp',
            'image/gif' => 'gif',
        ];
        $lowerMime = strtolower($mime);
        if (!isset($mimeExtMap[$lowerMime]) || !isset($mimeExtMap[strtolower((string) $imgInfo['mime'])])) {
            gp_json_response(400, ['ok' => false, 'error' => 'Only JPG, PNG, WebP, or GIF images are allowed.']);
        }
        $ext = $mimeExtMap[$lowerMime];

        $targetDir = GP_ROOT_DIR . DIRECTORY_SEPARATOR . 'images' . DIRECTORY_SEPARATOR . $folder;
        if (!gp_ensure_dir($targetDir)) {
            gp_json_response(500, ['ok' => false, 'error' => 'Upload folder images/' . $folder . ' is not writable.']);
        }

        $rawBase = pathinfo((string) ($_POST['filename'] ?? ($file['name'] ?? 'gp-interior')), PATHINFO_FILENAME);
        $slugBase = strtolower((string) preg_replace('/[^a-zA-Z0-9]+/', '-', $rawBase));
        $slugBase = trim($slugBase, '-');
        if ($slugBase === '') {
            $slugBase = 'gp-interior';
        }
        $slugBase = substr($slugBase, 0, 42);
        $finalName = $slugBase . '-' . bin2hex(random_bytes(4)) . '.' . $ext;
        $destPath = $targetDir . DIRECTORY_SEPARATOR . $finalName;

        if (!@move_uploaded_file($tmpPath, $destPath)) {
            gp_json_response(500, ['ok' => false, 'error' => 'Failed to save uploaded image to server disk.']);
        }

        gp_json_response(200, [
            'ok' => true,
            'path' => 'images/' . $folder . '/' . $finalName,
        ]);
        break;

    default:
        gp_json_response(400, ['ok' => false, 'error' => 'Unknown API action.']);
}

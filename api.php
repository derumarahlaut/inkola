<?php
// CORS (best-effort allow-list). The app is intended to be served from inkola.polkesban.online.
$allowed_origins = [
    'https://inkola.polkesban.online',
    'https://www.inkola.polkesban.online'
];
$origin = isset($_SERVER['HTTP_ORIGIN']) ? trim(strval($_SERVER['HTTP_ORIGIN'])) : '';
if ($origin !== '' && in_array($origin, $allowed_origins, true)) {
    header('Access-Control-Allow-Origin: ' . $origin);
    header('Vary: Origin');
} else {
    header('Access-Control-Allow-Origin: https://inkola.polkesban.online');
}
header('Access-Control-Allow-Credentials: true');
header("Content-Type: application/json; charset=UTF-8");
header("Access-Control-Allow-Methods: GET, POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type");

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

// Session hardening (best-effort)
$isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off');
if (function_exists('session_set_cookie_params')) {
    @session_set_cookie_params([
        'lifetime' => 0,
        'path' => '/',
        'secure' => $isHttps,
        'httponly' => true,
        'samesite' => 'Lax'
    ]);
}
@session_start();

// --- Load secrets/config (best-effort) ---
$inkolaConfig = [];
try {
    $tmpCfg = @include __DIR__ . '/.inkola_secrets/config.secret.php';
    if (!is_array($tmpCfg)) $tmpCfg = @include '/www/inkola_secrets/config.secret.php';
    if (!is_array($tmpCfg)) $tmpCfg = @include __DIR__ . '/config.secret.php';
    if (is_array($tmpCfg)) $inkolaConfig = $tmpCfg;
} catch (Throwable $e) {
    $inkolaConfig = [];
}

// --- KONFIGURASI DATABASE ---
$dbCfg = (isset($inkolaConfig['db']) && is_array($inkolaConfig['db'])) ? $inkolaConfig['db'] : [];
$host = isset($dbCfg['host']) ? strval($dbCfg['host']) : "localhost";
$user = isset($dbCfg['user']) ? strval($dbCfg['user']) : "";
$pass = isset($dbCfg['pass']) ? strval($dbCfg['pass']) : "";
$dbname = isset($dbCfg['name']) ? strval($dbCfg['name']) : "";

$INKOLA_GEMINI_API_KEY = isset($inkolaConfig['gemini_api_key']) ? trim(strval($inkolaConfig['gemini_api_key'])) : '';

$conn = new mysqli($host, $user, $pass, $dbname);
if ($conn->connect_error) {
    die(json_encode(["status" => "error", "message" => "Koneksi database gagal."]));
}

$method = $_SERVER['REQUEST_METHOD'];
ini_set('post_max_size', '10M');
ini_set('upload_max_filesize', '10M');

$input = json_decode(file_get_contents('php://input'), true);

// --- PERBAIKAN 1: Tangkap action dari JSON, POST, atau GET ---
$action = '';
if (isset($_GET['action'])) {
    $action = $_GET['action'];
} elseif (isset($_POST['action'])) {
    $action = $_POST['action'];
} elseif (is_array($input) && isset($input['action'])) {
    $action = $input['action'];
}

function inkola_current_user() {
    $uid = isset($_SESSION['inkola_user_id']) ? intval($_SESSION['inkola_user_id']) : 0;
    $role = isset($_SESSION['inkola_user_role']) ? strtolower(trim(strval($_SESSION['inkola_user_role']))) : '';
    return [
        'id' => $uid,
        'role' => $role,
        'is_authenticated' => ($uid > 0 && $role !== '')
    ];
}

function inkola_require_auth() {
    $u = inkola_current_user();
    if (!$u['is_authenticated']) {
        http_response_code(401);
        echo json_encode(["status" => "error", "message" => "Unauthorized. Silakan login kembali."]);
        exit;
    }
    return $u;
}

function inkola_is_admin($role) {
    return $role === 'admin';
}

function inkola_is_pasien($role) {
    return $role === 'pasien';
}

function inkola_is_nakes($role) {
    return ($role !== '' && $role !== 'pasien');
}

function inkola_can_set_ai_key($role) {
    // Only non-pasien users may set a custom API key via front-end.
    return ($role !== '' && $role !== 'pasien');
}

function inkola_get_session_ai_key_override($role) {
    if (!inkola_can_set_ai_key($role)) return '';
    $k = isset($_SESSION['inkola_gemini_api_key_override']) ? trim(strval($_SESSION['inkola_gemini_api_key_override'])) : '';
    return $k;
}

function inkola_set_session_ai_key_override($role, $key) {
    if (!inkola_can_set_ai_key($role)) return false;
    $k = trim(strval($key));
    if ($k === '') {
        unset($_SESSION['inkola_gemini_api_key_override']);
        return true;
    }
    // Basic sanity limits (do not over-validate provider formats)
    if (strlen($k) < 20 || strlen($k) > 200) return false;
    if (!preg_match('/^[A-Za-z0-9_\-\.]+$/', $k)) return false;
    $_SESSION['inkola_gemini_api_key_override'] = $k;
    return true;
}

function ensure_artikel_edukasi_columns($conn) {
    $runQuery = function($sql, $ignoreErrnos = []) use ($conn) {
        try {
            $ok = $conn->query($sql);
            if ($ok === false) {
                if (in_array(intval($conn->errno), $ignoreErrnos, true)) return false;
                throw new Exception($conn->error);
            }
            return true;
        } catch (mysqli_sql_exception $e) {
            if (in_array(intval($e->getCode()), $ignoreErrnos, true)) return false;
            throw new Exception($e->getMessage());
        }
    };

    // 1060 Duplicate column, 1061 Duplicate key name
    $alterStatements = [
        "ALTER TABLE artikel_edukasi ADD COLUMN target_user_id INT NULL",
        "ALTER TABLE artikel_edukasi ADD INDEX idx_target_user_id (target_user_id)"
    ];

    foreach ($alterStatements as $sql) {
        $runQuery($sql, [1060, 1061]);
    }
}

// Require auth by default.
// Exception: self-registration for pasien (add_user) is allowed without session.
$isPublicPasienRegister = false;
if ($action === 'add_user' && $method === 'POST') {
    $reqRole = is_array($input) && isset($input['peran']) ? strtolower(trim(strval($input['peran']))) : '';
    $u = inkola_current_user();
    $isPublicPasienRegister = (!$u['is_authenticated'] && $reqRole === 'pasien');
}
if (!$isPublicPasienRegister) {
    inkola_require_auth();
}

function ensure_skrining_gigi_mulut_table($conn) {
    $runQuery = function($sql, $ignoreErrnos = []) use ($conn) {
        try {
            $ok = $conn->query($sql);
            if ($ok === false) {
                if (in_array(intval($conn->errno), $ignoreErrnos, true)) return false;
                throw new Exception($conn->error);
            }
            return true;
        } catch (mysqli_sql_exception $e) {
            if (in_array(intval($e->getCode()), $ignoreErrnos, true)) return false;
            throw new Exception($e->getMessage());
        }
    };

    $createSql = "CREATE TABLE IF NOT EXISTS skrining_gigi_mulut (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        triase_level VARCHAR(20) NULL,
        triase_label VARCHAR(120) NULL,
        triase_note VARCHAR(255) NULL,
        data_json LONGTEXT NOT NULL,
        ai_json LONGTEXT NULL,
        ai_updated_at DATETIME NULL,
        selfcare_tasks_accepted_at DATETIME NULL,
        selfcare_tasks_accepted_ai_saved_at DATETIME NULL,
        selfcare_tasks_accepted_verified_at DATETIME NULL,
        INDEX idx_user_created (user_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

    try {
        $runQuery($createSql);
    } catch (Exception $e) {
        throw new Exception("Gagal menyiapkan tabel skrining: " . $e->getMessage());
    }

    // Tambahkan kolom baru jika tabel sudah ada versi lama
    $alterStatements = [
        "ALTER TABLE skrining_gigi_mulut ADD COLUMN ai_json LONGTEXT NULL",
        "ALTER TABLE skrining_gigi_mulut ADD COLUMN ai_updated_at DATETIME NULL",
        "ALTER TABLE skrining_gigi_mulut ADD COLUMN ai_review_json LONGTEXT NULL",
        "ALTER TABLE skrining_gigi_mulut ADD COLUMN ai_review_status VARCHAR(20) NULL",
        "ALTER TABLE skrining_gigi_mulut ADD COLUMN ai_reviewed_by INT NULL",
        "ALTER TABLE skrining_gigi_mulut ADD COLUMN ai_reviewed_at DATETIME NULL",
        "ALTER TABLE skrining_gigi_mulut ADD COLUMN selfcare_tasks_accepted_at DATETIME NULL",
        "ALTER TABLE skrining_gigi_mulut ADD COLUMN selfcare_tasks_accepted_ai_saved_at DATETIME NULL",
        "ALTER TABLE skrining_gigi_mulut ADD COLUMN selfcare_tasks_accepted_verified_at DATETIME NULL"
    ];

    foreach ($alterStatements as $sql) {
        try {
            // 1060 = Duplicate column name
            $runQuery($sql, [1060]);
        } catch (Exception $e) {
            throw new Exception("Gagal migrasi tabel skrining: " . $e->getMessage());
        }
    }
}

function ensure_gula_darah_ai_table($conn) {
    $runQuery = function($sql, $ignoreErrnos = []) use ($conn) {
        try {
            $ok = $conn->query($sql);
            if ($ok === false) {
                if (in_array(intval($conn->errno), $ignoreErrnos, true)) return false;
                throw new Exception($conn->error);
            }
            return true;
        } catch (mysqli_sql_exception $e) {
            if (in_array(intval($e->getCode()), $ignoreErrnos, true)) return false;
            throw new Exception($e->getMessage());
        }
    };

    $createSql = "CREATE TABLE IF NOT EXISTS gula_darah_ai (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ai_json LONGTEXT NULL,
        ai_updated_at DATETIME NULL,
        ai_model VARCHAR(120) NULL,
        ai_source_last_at DATETIME NULL,
        ai_review_json LONGTEXT NULL,
        ai_review_status VARCHAR(20) NULL,
        ai_reviewed_by INT NULL,
        ai_reviewed_at DATETIME NULL,
        selfcare_tasks_accepted_at DATETIME NULL,
        selfcare_tasks_accepted_ai_saved_at DATETIME NULL,
        selfcare_tasks_accepted_verified_at DATETIME NULL,
        UNIQUE KEY uniq_user (user_id),
        INDEX idx_user_updated (user_id, ai_updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

    try {
        $runQuery($createSql);
    } catch (Exception $e) {
        throw new Exception("Gagal menyiapkan tabel gula_darah_ai: " . $e->getMessage());
    }

    $alterStatements = [
        "ALTER TABLE gula_darah_ai ADD COLUMN ai_json LONGTEXT NULL",
        "ALTER TABLE gula_darah_ai ADD COLUMN ai_updated_at DATETIME NULL",
        "ALTER TABLE gula_darah_ai ADD COLUMN ai_model VARCHAR(120) NULL",
        "ALTER TABLE gula_darah_ai ADD COLUMN ai_source_last_at DATETIME NULL",
        "ALTER TABLE gula_darah_ai ADD COLUMN ai_review_json LONGTEXT NULL",
        "ALTER TABLE gula_darah_ai ADD COLUMN ai_review_status VARCHAR(20) NULL",
        "ALTER TABLE gula_darah_ai ADD COLUMN ai_reviewed_by INT NULL",
        "ALTER TABLE gula_darah_ai ADD COLUMN ai_reviewed_at DATETIME NULL",
        "ALTER TABLE gula_darah_ai ADD COLUMN selfcare_tasks_accepted_at DATETIME NULL",
        "ALTER TABLE gula_darah_ai ADD COLUMN selfcare_tasks_accepted_ai_saved_at DATETIME NULL",
        "ALTER TABLE gula_darah_ai ADD COLUMN selfcare_tasks_accepted_verified_at DATETIME NULL"
    ];
    foreach ($alterStatements as $sql) {
        try {
            $runQuery($sql, [1060]);
        } catch (Exception $e) {
            throw new Exception("Gagal migrasi tabel gula_darah_ai: " . $e->getMessage());
        }
    }
}

function ensure_users_profile_columns($conn) {
    $runQuery = function($sql, $ignoreErrnos = []) use ($conn) {
        try {
            $ok = $conn->query($sql);
            if ($ok === false) {
                if (in_array(intval($conn->errno), $ignoreErrnos, true)) return false;
                throw new Exception($conn->error);
            }
            return true;
        } catch (mysqli_sql_exception $e) {
            if (in_array(intval($e->getCode()), $ignoreErrnos, true)) return false;
            throw new Exception($e->getMessage());
        }
    };

    $alterStatements = [
        "ALTER TABLE users ADD COLUMN foto_url VARCHAR(255) NULL",
        "ALTER TABLE users ADD COLUMN no_str VARCHAR(64) NULL",
        "ALTER TABLE users ADD COLUMN no_sip VARCHAR(64) NULL"
    ];

    foreach ($alterStatements as $sql) {
        try {
            // 1060 = Duplicate column name
            $runQuery($sql, [1060]);
        } catch (Exception $e) {
            throw new Exception("Gagal migrasi tabel users: " . $e->getMessage());
        }
    }
}

function bind_params_dynamic($stmt, $types, &$values) {
    $bind = [];
    $bind[] = &$types;
    foreach ($values as $k => &$v) {
        $bind[] = &$v;
    }
    return call_user_func_array([$stmt, 'bind_param'], $bind);
}

function inkola_http_post_json($url, $body, $timeoutSeconds = 20) {
    $json = json_encode($body, JSON_UNESCAPED_UNICODE);
    if ($json === false) $json = '{}';

    $ctx = stream_context_create([
        'http' => [
            'method' => 'POST',
            'header' => "Content-Type: application/json\r\nAccept: application/json\r\n",
            'content' => $json,
            'timeout' => $timeoutSeconds,
            'ignore_errors' => true
        ]
    ]);

    $resp = @file_get_contents($url, false, $ctx);
    $headers = isset($http_response_header) ? $http_response_header : [];
    $status = 0;
    if (is_array($headers) && count($headers) > 0) {
        if (preg_match('#HTTP/\\S+\\s+(\\d{3})#', strval($headers[0]), $m)) {
            $status = intval($m[1]);
        }
    }

    return [$status, $resp, $headers];
}

// ==============================================================================
// AI KEY OVERRIDE (session) - for Nakes/Admin only
// ==============================================================================
if ($action === 'set_ai_key' && $method === 'POST') {
    $u = inkola_require_auth();
    if (!inkola_can_set_ai_key($u['role'])) {
        http_response_code(403);
        echo json_encode(["status" => "error", "message" => "Forbidden."]);
        exit;
    }

    $key = (is_array($input) && array_key_exists('api_key', $input)) ? strval($input['api_key']) : '';
    $ok = inkola_set_session_ai_key_override($u['role'], $key);
    if (!$ok) {
        http_response_code(400);
        echo json_encode(["status" => "error", "message" => "API key tidak valid."]);
        exit;
    }
    echo json_encode(["status" => "success"]);
    exit;
}

// ==============================================================================
// AI PROXY (Gemini) - server-side API key
// ==============================================================================
if (($action === 'ai_generate_content' || $action === 'ai_predict_image') && $method === 'POST') {
    global $INKOLA_GEMINI_API_KEY;
    $u = inkola_current_user();

    // Optional per-session override (only for non-pasien)
    $providedKey = (is_array($input) && isset($input['api_key'])) ? trim(strval($input['api_key'])) : '';
    if ($providedKey !== '' && inkola_can_set_ai_key($u['role'])) {
        // Store in session for subsequent proxy calls
        inkola_set_session_ai_key_override($u['role'], $providedKey);
    }

    $sessionKey = inkola_get_session_ai_key_override($u['role']);
    $effectiveKey = ($sessionKey !== '') ? $sessionKey : $INKOLA_GEMINI_API_KEY;

    if ($effectiveKey === '' || strtoupper($effectiveKey) === 'REPLACE_ME') {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "AI belum dikonfigurasi di server."]);
        exit;
    }

    $model = (is_array($input) && isset($input['model'])) ? trim(strval($input['model'])) : '';
    $body = (is_array($input) && isset($input['body']) && is_array($input['body'])) ? $input['body'] : null;

    if ($model === '' || $body === null) {
        http_response_code(400);
        echo json_encode(["status" => "error", "message" => "Payload AI tidak valid."]);
        exit;
    }

    // Basic model name validation to avoid path injection.
    if (!preg_match('/^[a-zA-Z0-9._-]+$/', $model)) {
        http_response_code(400);
        echo json_encode(["status" => "error", "message" => "Model AI tidak valid."]);
        exit;
    }

    $op = ($action === 'ai_generate_content') ? 'generateContent' : 'predict';
    $url = 'https://generativelanguage.googleapis.com/v1beta/models/' . rawurlencode($model) . ':' . $op . '?key=' . rawurlencode($effectiveKey);

    [$status, $resp] = inkola_http_post_json($url, $body, 25);
    if ($status <= 0) $status = 502;
    if ($status < 100 || $status > 599) $status = 502;

    http_response_code($status);
    if ($resp === false || $resp === null || $resp === '') {
        echo json_encode(["status" => "error", "message" => "Gagal menghubungi AI."]);
    } else {
        // Forward raw JSON from Gemini.
        echo $resp;
    }
    exit;
}

// ==============================================================================
// 1. ENDPOINT: MENGAMBIL DATA GRAFIK GULA DARAH
// ==============================================================================
if ($action == 'get_gula_darah' && $method == 'GET') {
    $user_id = isset($_GET['user_id']) ? intval($_GET['user_id']) : 0;
    
    $stmt = $conn->prepare("SELECT nilai, tanggal_waktu FROM gula_darah WHERE user_id = ? ORDER BY tanggal_waktu DESC LIMIT 7");
    $stmt->bind_param("i", $user_id);
    $stmt->execute();
    $result = $stmt->get_result();
    
    $data_grafik = [];
    $label_waktu = [];
    
    $rows = array_reverse($result->fetch_all(MYSQLI_ASSOC));

    $last_at = null;
    if (count($rows) > 0) {
        $lastRow = $rows[count($rows) - 1];
        $last_at = isset($lastRow['tanggal_waktu']) ? $lastRow['tanggal_waktu'] : null;
    }
    
    foreach ($rows as $row) {
        $data_grafik[] = (int)$row['nilai'];
        $label_waktu[] = date("d/m", strtotime($row['tanggal_waktu']));
    }
    
    echo json_encode(["status" => "success", "data" => $data_grafik, "labels" => $label_waktu, "meta" => ["last_at" => $last_at]]);
    $stmt->close();

// ============================================================================
// 1B. ENDPOINT: AMBIL ANALISIS AI GULA DARAH (1 record / user)
// ============================================================================
} elseif ($action == 'get_gula_darah_ai' && $method == 'GET') {
    $user_id = isset($_GET['user_id']) ? intval($_GET['user_id']) : 0;
    if ($user_id <= 0) {
        echo json_encode(["status" => "error", "message" => "user_id tidak valid."]);
        exit;
    }

    try {
        ensure_gula_darah_ai_table($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
        exit;
    }

    $stmt = $conn->prepare("SELECT g.user_id, g.created_at, g.ai_json, g.ai_updated_at, g.ai_model, g.ai_source_last_at, g.ai_review_json, g.ai_review_status, g.ai_reviewed_by, g.ai_reviewed_at, g.selfcare_tasks_accepted_at, g.selfcare_tasks_accepted_ai_saved_at, g.selfcare_tasks_accepted_verified_at, u.nama_lengkap AS ai_reviewed_by_name
        FROM gula_darah_ai g
        LEFT JOIN users u ON g.ai_reviewed_by = u.id
        WHERE g.user_id = ? LIMIT 1");
    if (!$stmt) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $stmt->bind_param("i", $user_id);
    $stmt->execute();
    $res = $stmt->get_result();
    $row = $res->fetch_assoc();
    $stmt->close();

    if (!$row) {
        echo json_encode(["status" => "success", "data" => null]);
        exit;
    }

    $ai = null;
    if (!empty($row['ai_json'])) {
        $ai = json_decode($row['ai_json'], true);
    }
    $ai_review = null;
    if (!empty($row['ai_review_json'])) {
        $ai_review = json_decode($row['ai_review_json'], true);
    }

    echo json_encode(["status" => "success", "data" => [
        "user_id" => intval($row['user_id']),
        "created_at" => $row['created_at'],
        "ai" => $ai,
        "ai_updated_at" => $row['ai_updated_at'],
        "ai_model" => $row['ai_model'],
        "ai_source_last_at" => $row['ai_source_last_at'],
        "ai_review" => $ai_review,
        "ai_review_status" => $row['ai_review_status'],
        "ai_reviewed_by" => $row['ai_reviewed_by'],
        "ai_reviewed_at" => $row['ai_reviewed_at'],
        "selfcare_tasks_accepted_at" => $row['selfcare_tasks_accepted_at'],
        "selfcare_tasks_accepted_ai_saved_at" => $row['selfcare_tasks_accepted_ai_saved_at'],
        "selfcare_tasks_accepted_verified_at" => $row['selfcare_tasks_accepted_verified_at'],
        "ai_reviewed_by_name" => $row['ai_reviewed_by_name']
    ]]);

// ============================================================================
// 1C. ENDPOINT: SIMPAN ANALISIS AI GULA DARAH (reset review)
// ============================================================================
} elseif ($action == 'save_gula_darah_ai' && $method == 'POST') {
    $user_id = isset($input['user_id']) ? intval($input['user_id']) : 0;
    $ai_model = isset($input['ai_model']) ? trim(strval($input['ai_model'])) : '';
    $hasAiKey = is_array($input) && array_key_exists('ai', $input);
    $aiIsNull = $hasAiKey && $input['ai'] === null;
    $ai = (isset($input['ai']) && is_array($input['ai'])) ? $input['ai'] : null;

    if ($user_id <= 0 || !$hasAiKey) {
        echo json_encode(["status" => "error", "message" => "Payload tidak valid."]);
        exit;
    }

    try {
        ensure_gula_darah_ai_table($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
        exit;
    }

    // Cari timestamp gula darah terbaru untuk user ini
    $lastAt = null;
    $qLast = $conn->prepare("SELECT MAX(tanggal_waktu) AS last_at FROM gula_darah WHERE user_id = ?");
    if ($qLast) {
        $qLast->bind_param("i", $user_id);
        $qLast->execute();
        $rLast = $qLast->get_result();
        $rowLast = $rLast->fetch_assoc();
        $lastAt = $rowLast && !empty($rowLast['last_at']) ? $rowLast['last_at'] : null;
        $qLast->close();
    }

    $aiPayload = null;
    $ai_json = null;
    if (!$aiIsNull && $ai !== null) {
        $aiPayload = [
            "model" => $ai_model ?: "unknown",
            "saved_at" => date('Y-m-d H:i:s'),
            "source_last_at" => $lastAt,
            "result" => $ai
        ];
        $ai_json = json_encode($aiPayload, JSON_UNESCAPED_UNICODE);
        if ($ai_json === false) {
            echo json_encode(["status" => "error", "message" => "Gagal encode AI JSON."]);
            exit;
        }
    } else {
        $ai_json = null;
    }

    // Upsert: simpan AI dan reset review + reset persetujuan asuhan mandiri
    $sql = "INSERT INTO gula_darah_ai (user_id, ai_json, ai_updated_at, ai_model, ai_source_last_at, ai_review_json, ai_review_status, ai_reviewed_by, ai_reviewed_at, selfcare_tasks_accepted_at, selfcare_tasks_accepted_ai_saved_at, selfcare_tasks_accepted_verified_at)
            VALUES (?, ?, " . ($aiIsNull ? "NULL" : "NOW()") . ", ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL)
            ON DUPLICATE KEY UPDATE
                ai_json = VALUES(ai_json),
                ai_updated_at = " . ($aiIsNull ? "NULL" : "NOW()") . ",
                ai_model = VALUES(ai_model),
                ai_source_last_at = VALUES(ai_source_last_at),
                ai_review_json = NULL,
                ai_review_status = NULL,
                ai_reviewed_by = NULL,
                ai_reviewed_at = NULL,
                selfcare_tasks_accepted_at = NULL,
                selfcare_tasks_accepted_ai_saved_at = NULL,
                selfcare_tasks_accepted_verified_at = NULL";
    $stmt = $conn->prepare($sql);
    if (!$stmt) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $stmt->bind_param("isss", $user_id, $ai_json, $ai_model, $lastAt);
    if (!$stmt->execute()) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Gagal menyimpan AI: " . $stmt->error]);
        $stmt->close();
        exit;
    }
    $stmt->close();

    echo json_encode(["status" => "success", "message" => ($aiIsNull ? "Analisis AI dihapus." : "Analisis AI gula darah tersimpan."), "data" => ["ai" => $aiPayload]]);

// ============================================================================
// 1D. ENDPOINT: SIMPAN REVIEW/VERIFIKASI AI GULA DARAH (Ners)
// ============================================================================
} elseif ($action == 'save_gula_darah_ai_review' && $method == 'POST') {
    $user_id = isset($input['user_id']) ? intval($input['user_id']) : 0;
    $reviewer_id = isset($input['reviewer_id']) ? intval($input['reviewer_id']) : 0;
    $status = isset($input['status']) ? trim(strval($input['status'])) : '';
    $hasReviewKey = is_array($input) && array_key_exists('ai_review', $input);
    $reviewIsNull = $hasReviewKey && $input['ai_review'] === null;
    $ai_review = (isset($input['ai_review']) && is_array($input['ai_review'])) ? $input['ai_review'] : null;

    if ($user_id <= 0 || $reviewer_id <= 0 || !$hasReviewKey) {
        echo json_encode(["status" => "error", "message" => "Payload tidak valid."]);
        exit;
    }

    $status = strtolower($status);
    $allowed = ["draft", "verified", "reset"];
    if (!in_array($status, $allowed, true)) {
        echo json_encode(["status" => "error", "message" => "Status review tidak valid."]);
        exit;
    }
    if ($status !== 'reset' && ($reviewIsNull || $ai_review === null)) {
        echo json_encode(["status" => "error", "message" => "Payload AI review tidak valid."]);
        exit;
    }

    try {
        ensure_gula_darah_ai_table($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
        exit;
    }

    // Guard role reviewer: bukan pasien
    $cekReviewer = $conn->prepare("SELECT id, peran FROM users WHERE id = ? LIMIT 1");
    if (!$cekReviewer) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $cekReviewer->bind_param("i", $reviewer_id);
    $cekReviewer->execute();
    $revRes = $cekReviewer->get_result();
    $revRow = $revRes->fetch_assoc();
    $cekReviewer->close();
    $revRole = $revRow && !empty($revRow['peran']) ? strtolower(trim(strval($revRow['peran']))) : '';
    if (!$revRow || !$revRole || $revRole === 'pasien') {
        echo json_encode(["status" => "error", "message" => "Hanya tenaga kesehatan yang dapat melakukan review/verifikasi gula darah."]);
        exit;
    }

    // Pastikan record AI ada
    $cek = $conn->prepare("SELECT user_id FROM gula_darah_ai WHERE user_id = ? LIMIT 1");
    if (!$cek) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $cek->bind_param("i", $user_id);
    $cek->execute();
    $cekRes = $cek->get_result();
    $exists = $cekRes->fetch_assoc();
    $cek->close();
    if (!$exists) {
        echo json_encode(["status" => "error", "message" => "Analisis AI gula darah belum tersedia."]);
        exit;
    }

    if ($status === 'reset') {
        $stmt = $conn->prepare("UPDATE gula_darah_ai SET ai_review_json = NULL, ai_review_status = NULL, ai_reviewed_by = NULL, ai_reviewed_at = NULL WHERE user_id = ?");
        if (!$stmt) {
            http_response_code(500);
            echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
            exit;
        }
        $stmt->bind_param("i", $user_id);
        if (!$stmt->execute()) {
            http_response_code(500);
            echo json_encode(["status" => "error", "message" => "Gagal reset review: " . $stmt->error]);
            $stmt->close();
            exit;
        }
        $stmt->close();
    } else {
        $reviewPayload = [
            "model" => "manual_review",
            "saved_at" => date('Y-m-d H:i:s'),
            "result" => $ai_review
        ];
        $ai_review_json = json_encode($reviewPayload, JSON_UNESCAPED_UNICODE);
        if ($ai_review_json === false) {
            echo json_encode(["status" => "error", "message" => "Gagal encode AI review JSON."]);
            exit;
        }

        $stmt = $conn->prepare("UPDATE gula_darah_ai SET ai_review_json = ?, ai_review_status = ?, ai_reviewed_by = ?, ai_reviewed_at = NOW() WHERE user_id = ?");
        if (!$stmt) {
            http_response_code(500);
            echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
            exit;
        }
        $stmt->bind_param("ssii", $ai_review_json, $status, $reviewer_id, $user_id);
        if (!$stmt->execute()) {
            http_response_code(500);
            echo json_encode(["status" => "error", "message" => "Gagal menyimpan review: " . $stmt->error]);
            $stmt->close();
            exit;
        }
        $stmt->close();
    }

    // Kembalikan record terbaru
    $stmt = $conn->prepare("SELECT g.user_id, g.created_at, g.ai_json, g.ai_updated_at, g.ai_model, g.ai_source_last_at, g.ai_review_json, g.ai_review_status, g.ai_reviewed_by, g.ai_reviewed_at, g.selfcare_tasks_accepted_at, g.selfcare_tasks_accepted_ai_saved_at, g.selfcare_tasks_accepted_verified_at, u.nama_lengkap AS ai_reviewed_by_name
        FROM gula_darah_ai g
        LEFT JOIN users u ON g.ai_reviewed_by = u.id
        WHERE g.user_id = ? LIMIT 1");
    if (!$stmt) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $stmt->bind_param("i", $user_id);
    $stmt->execute();
    $res = $stmt->get_result();
    $row = $res->fetch_assoc();
    $stmt->close();

    $ai = null;
    if ($row && !empty($row['ai_json'])) $ai = json_decode($row['ai_json'], true);
    $ai_review = null;
    if ($row && !empty($row['ai_review_json'])) $ai_review = json_decode($row['ai_review_json'], true);

    echo json_encode(["status" => "success", "message" => "Review tersimpan.", "data" => ["record" => [
        "user_id" => $user_id,
        "created_at" => $row ? $row['created_at'] : null,
        "ai" => $ai,
        "ai_updated_at" => $row ? $row['ai_updated_at'] : null,
        "ai_model" => $row ? $row['ai_model'] : null,
        "ai_source_last_at" => $row ? $row['ai_source_last_at'] : null,
        "ai_review" => $ai_review,
        "ai_review_status" => $row ? $row['ai_review_status'] : null,
        "ai_reviewed_by" => $row ? $row['ai_reviewed_by'] : null,
        "ai_reviewed_at" => $row ? $row['ai_reviewed_at'] : null,
        "selfcare_tasks_accepted_at" => $row ? $row['selfcare_tasks_accepted_at'] : null,
        "selfcare_tasks_accepted_ai_saved_at" => $row ? $row['selfcare_tasks_accepted_ai_saved_at'] : null,
        "selfcare_tasks_accepted_verified_at" => $row ? $row['selfcare_tasks_accepted_verified_at'] : null,
        "ai_reviewed_by_name" => $row ? $row['ai_reviewed_by_name'] : null
    ]]]);

// ============================================================================
// 1E. ENDPOINT: SIMPAN PERSETUJUAN ASUHAN MANDIRI (PASIEN) -> TUGAS HARIAN
// ============================================================================
} elseif ($action == 'save_gula_darah_selfcare_accept' && $method == 'POST') {
    $user_id = isset($input['user_id']) ? intval($input['user_id']) : 0;
    $accepted_ai_saved_at = isset($input['accepted_ai_saved_at']) ? trim(strval($input['accepted_ai_saved_at'])) : '';
    $accepted_verified_at = isset($input['accepted_verified_at']) ? trim(strval($input['accepted_verified_at'])) : '';

    if ($user_id <= 0) {
        echo json_encode(["status" => "error", "message" => "user_id tidak valid."]);
        exit;
    }

    try {
        ensure_gula_darah_ai_table($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
        exit;
    }

    // Pastikan record AI ada
    $cek = $conn->prepare("SELECT user_id FROM gula_darah_ai WHERE user_id = ? LIMIT 1");
    if (!$cek) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $cek->bind_param("i", $user_id);
    $cek->execute();
    $cekRes = $cek->get_result();
    $exists = $cekRes->fetch_assoc();
    $cek->close();
    if (!$exists) {
        echo json_encode(["status" => "error", "message" => "Analisis AI gula darah belum tersedia."]);
        exit;
    }

    $accepted_ai_saved_at = $accepted_ai_saved_at !== '' ? $accepted_ai_saved_at : null;
    $accepted_verified_at = $accepted_verified_at !== '' ? $accepted_verified_at : null;

    $stmt = $conn->prepare("UPDATE gula_darah_ai SET selfcare_tasks_accepted_at = NOW(), selfcare_tasks_accepted_ai_saved_at = ?, selfcare_tasks_accepted_verified_at = ? WHERE user_id = ?");
    if (!$stmt) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $stmt->bind_param("ssi", $accepted_ai_saved_at, $accepted_verified_at, $user_id);
    if (!$stmt->execute()) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Gagal menyimpan persetujuan: " . $stmt->error]);
        $stmt->close();
        exit;
    }
    $stmt->close();

    // Kembalikan record terbaru (minimal field yang diperlukan)
    $stmt = $conn->prepare("SELECT g.user_id, g.created_at, g.ai_json, g.ai_updated_at, g.ai_model, g.ai_source_last_at, g.ai_review_json, g.ai_review_status, g.ai_reviewed_by, g.ai_reviewed_at, g.selfcare_tasks_accepted_at, g.selfcare_tasks_accepted_ai_saved_at, g.selfcare_tasks_accepted_verified_at, u.nama_lengkap AS ai_reviewed_by_name
        FROM gula_darah_ai g
        LEFT JOIN users u ON g.ai_reviewed_by = u.id
        WHERE g.user_id = ? LIMIT 1");
    if (!$stmt) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $stmt->bind_param("i", $user_id);
    $stmt->execute();
    $res = $stmt->get_result();
    $row = $res->fetch_assoc();
    $stmt->close();

    $ai = null;
    if ($row && !empty($row['ai_json'])) $ai = json_decode($row['ai_json'], true);
    $ai_review = null;
    if ($row && !empty($row['ai_review_json'])) $ai_review = json_decode($row['ai_review_json'], true);

    echo json_encode(["status" => "success", "message" => "Persetujuan tersimpan.", "data" => ["record" => [
        "user_id" => intval($row['user_id']),
        "created_at" => $row['created_at'],
        "ai" => $ai,
        "ai_updated_at" => $row['ai_updated_at'],
        "ai_model" => $row['ai_model'],
        "ai_source_last_at" => $row['ai_source_last_at'],
        "ai_review" => $ai_review,
        "ai_review_status" => $row['ai_review_status'],
        "ai_reviewed_by" => $row['ai_reviewed_by'],
        "ai_reviewed_at" => $row['ai_reviewed_at'],
        "selfcare_tasks_accepted_at" => $row['selfcare_tasks_accepted_at'],
        "selfcare_tasks_accepted_ai_saved_at" => $row['selfcare_tasks_accepted_ai_saved_at'],
        "selfcare_tasks_accepted_verified_at" => $row['selfcare_tasks_accepted_verified_at'],
        "ai_reviewed_by_name" => $row['ai_reviewed_by_name']
    ]]]);

// ==============================================================================
// 2. ENDPOINT: MENYIMPAN GULA DARAH BARU
// ==============================================================================
} elseif ($action == 'save_gula_darah' && $method == 'POST') {
    $user_id = $input['user_id'];
    $nilai = $input['nilai'];
    $waktu_pengukuran = isset($input['waktu_pengukuran']) ? $input['waktu_pengukuran'] : 'acak'; 
    $tanggal_waktu = date('Y-m-d H:i:s');

    $stmt = $conn->prepare("INSERT INTO gula_darah (user_id, nilai, waktu_pengukuran, tanggal_waktu) VALUES (?, ?, ?, ?)");
    $stmt->bind_param("iiss", $user_id, $nilai, $waktu_pengukuran, $tanggal_waktu);
    
    if ($stmt->execute()) {
        echo json_encode(["status" => "success", "message" => "Data gula darah berhasil disimpan."]);
    } else {
        echo json_encode(["status" => "error", "message" => "Gagal menyimpan data."]);
    }
    $stmt->close();

// ==============================================================================
// 3. ENDPOINT: MENGAMBIL RIWAYAT CHAT
// ==============================================================================
} elseif ($action == 'get_chat' && $method == 'GET') {
    $pasien_id = isset($_GET['pasien_id']) ? intval($_GET['pasien_id']) : 0;
    $ners_id = isset($_GET['ners_id']) ? intval($_GET['ners_id']) : 2;

    $sql = "SELECT p.*, u.nama_lengkap as nama_pengirim, u.peran 
            FROM pesan_konsultasi p 
            JOIN users u ON p.pengirim_id = u.id 
            WHERE (p.pengirim_id = ? AND p.penerima_id = ?) 
               OR (p.pengirim_id = ? AND p.penerima_id = ?) 
            ORDER BY p.tanggal_kirim ASC";
            
    $stmt = $conn->prepare($sql);
    $stmt->bind_param("iiii", $pasien_id, $ners_id, $ners_id, $pasien_id);
    $stmt->execute();
    $result = $stmt->get_result();
    
    $chats = [];
    while($row = $result->fetch_assoc()) {
        $row['waktu_format'] = date("H:i", strtotime($row['tanggal_kirim']));
        $chats[] = $row;
    }
    
    echo json_encode(["status" => "success", "data" => $chats]);
    $stmt->close();

// ==============================================================================
// 4. ENDPOINT: MENGIRIM PESAN CHAT
// ==============================================================================
} elseif ($action == 'send_chat' && $method == 'POST') {
    $pengirim_id = $input['pengirim_id'];
    $penerima_id = $input['penerima_id'];
    $pesan = $input['pesan'];

    $stmt = $conn->prepare("INSERT INTO pesan_konsultasi (pengirim_id, penerima_id, pesan) VALUES (?, ?, ?)");
    $stmt->bind_param("iis", $pengirim_id, $penerima_id, $pesan);
    
    if ($stmt->execute()) {
        echo json_encode(["status" => "success", "message" => "Pesan terkirim."]);
    } else {
        echo json_encode(["status" => "error", "message" => "Gagal mengirim pesan."]);
    }
    $stmt->close();

// ==============================================================================
// 5. ENDPOINT: MENGAMBIL EDUKASI
// ==============================================================================
} elseif ($action == 'get_edukasi' && $method == 'GET') {
    $me = inkola_current_user();
    try {
        ensure_artikel_edukasi_columns($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Gagal menyiapkan tabel edukasi: " . $e->getMessage()]);
        exit;
    }

    if (inkola_is_pasien($me['role'])) {
        $stmt = $conn->prepare("SELECT * FROM artikel_edukasi WHERE target_user_id IS NULL OR target_user_id = ? ORDER BY tanggal_publikasi DESC");
        if (!$stmt) {
            http_response_code(500);
            echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
            exit;
        }
        $stmt->bind_param('i', $me['id']);
        $stmt->execute();
        $result = $stmt->get_result();
    } else {
        $result = $conn->query("SELECT * FROM artikel_edukasi ORDER BY tanggal_publikasi DESC");
    }
    $edukasi = [];
    if($result) {
        while($row = $result->fetch_assoc()) {
            $edukasi[] = $row;
        }
    }
    if (isset($stmt) && $stmt) $stmt->close();
    echo json_encode(["status" => "success", "data" => $edukasi]);

// ==============================================================================
// 6. ENDPOINT: MENYIMPAN EDUKASI BARU
// ==============================================================================
} elseif ($action == 'save_edukasi' && $method == 'POST') {
    $me = inkola_current_user();
    if (!inkola_is_nakes($me['role'])) {
        http_response_code(403);
        echo json_encode(["status" => "error", "message" => "Akses ditolak."]);
        exit;
    }

    try {
        ensure_artikel_edukasi_columns($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Gagal menyiapkan tabel edukasi: " . $e->getMessage()]);
        exit;
    }

    $judul = $input['judul'];
    $konten_teks = $input['konten_teks']; 
    $kategori = 'artikel';
    $target_user_id = NULL;
    if (is_array($input) && array_key_exists('target_user_id', $input)) {
        $v = $input['target_user_id'];
        $target_user_id = ($v === NULL || $v === '' || intval($v) <= 0) ? NULL : intval($v);
    }

    $stmt = $conn->prepare("INSERT INTO artikel_edukasi (judul, konten_teks, kategori, target_user_id) VALUES (?, ?, ?, ?)");
    $stmt->bind_param("sssi", $judul, $konten_teks, $kategori, $target_user_id);
    
    if ($stmt->execute()) {
        echo json_encode(["status" => "success", "message" => "Edukasi berhasil diterbitkan."]);
    } else {
        echo json_encode(["status" => "error", "message" => "Gagal menerbitkan edukasi."]);
    }
    $stmt->close();

// ==============================================================================
// 6B. ENDPOINT BARU: UPDATE EDUKASI (EDIT)
// ==============================================================================
} elseif ($action == 'update_edukasi' && $method == 'POST') {
    $me = inkola_current_user();
    if (!inkola_is_nakes($me['role'])) {
        http_response_code(403);
        echo json_encode(["status" => "error", "message" => "Akses ditolak."]);
        exit;
    }

    try {
        ensure_artikel_edukasi_columns($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Gagal menyiapkan tabel edukasi: " . $e->getMessage()]);
        exit;
    }

    $id = isset($input['id']) ? intval($input['id']) : 0;
    $judul = $input['judul'];
    $konten_teks = $input['konten_teks']; 
    $target_user_id = NULL;
    if (is_array($input) && array_key_exists('target_user_id', $input)) {
        $v = $input['target_user_id'];
        $target_user_id = ($v === NULL || $v === '' || intval($v) <= 0) ? NULL : intval($v);
    }

    if ($id <= 0) {
        echo json_encode(["status" => "error", "message" => "ID Edukasi tidak valid."]);
        exit;
    }

    $stmt = $conn->prepare("UPDATE artikel_edukasi SET judul = ?, konten_teks = ?, target_user_id = ? WHERE id = ?");
    $stmt->bind_param("ssii", $judul, $konten_teks, $target_user_id, $id);
    
    if ($stmt->execute()) {
        echo json_encode(["status" => "success", "message" => "Edukasi berhasil diperbarui."]);
    } else {
        echo json_encode(["status" => "error", "message" => "Gagal memperbarui edukasi."]);
    }
    $stmt->close();

// ==============================================================================
// 6C. ENDPOINT BARU: HAPUS EDUKASI
// ==============================================================================
} elseif ($action == 'delete_edukasi' && $method == 'POST') {
    $me = inkola_current_user();
    if (!inkola_is_nakes($me['role'])) {
        http_response_code(403);
        echo json_encode(["status" => "error", "message" => "Akses ditolak."]);
        exit;
    }

    $id = isset($input['id']) ? intval($input['id']) : 0;

    if ($id <= 0) {
        echo json_encode(["status" => "error", "message" => "ID Edukasi tidak valid."]);
        exit;
    }

    $stmt = $conn->prepare("DELETE FROM artikel_edukasi WHERE id = ?");
    $stmt->bind_param("i", $id);
    
    if ($stmt->execute()) {
        echo json_encode(["status" => "success", "message" => "Edukasi berhasil dihapus."]);
    } else {
        echo json_encode(["status" => "error", "message" => "Gagal menghapus edukasi."]);
    }
    $stmt->close();

// ==============================================================================
// 7. ENDPOINT: MENAMBAH PENGGUNA BARU (ADMIN)
// ==============================================================================
} elseif ($action == 'add_user' && $method == 'POST') {
    $me = inkola_current_user();
    $nama_lengkap = $input['nama_lengkap'];
    $email = $input['email'];
    $password_hash = password_hash($input['password'], PASSWORD_DEFAULT);
    $peran = isset($input['peran']) ? strtolower(trim(strval($input['peran']))) : '';
    $nik = $input['nik'] ?? NULL;
    $jenis_kelamin = $input['jenis_kelamin'] ?? 'P';
    $tanggal_lahir = $input['tanggal_lahir'] ?? date('2000-01-01'); // default jika tidak diisi

    // Public registration is only allowed for pasien.
    if (!$me['is_authenticated']) {
        if ($peran !== 'pasien') {
            http_response_code(403);
            echo json_encode(["status" => "error", "message" => "Akses ditolak."]);
            exit;
        }
    } else {
        // Authenticated user must be admin to create non-pasien accounts.
        if (!inkola_is_admin($me['role'])) {
            if ($peran !== 'pasien') {
                http_response_code(403);
                echo json_encode(["status" => "error", "message" => "Hanya admin yang boleh membuat akun tenaga kesehatan/admin."]);
                exit;
            }
        }
    }

    $stmt = $conn->prepare("INSERT INTO users (nama_lengkap, email, password_hash, peran, nik, jenis_kelamin, tanggal_lahir) VALUES (?, ?, ?, ?, ?, ?, ?)");
    $stmt->bind_param("sssssss", $nama_lengkap, $email, $password_hash, $peran, $nik, $jenis_kelamin, $tanggal_lahir);
    
    if ($stmt->execute()) {
        echo json_encode(["status" => "success", "message" => "Pengguna berhasil ditambahkan", "new_id" => $conn->insert_id]);
    } else {
        echo json_encode(["status" => "error", "message" => "Gagal menambahkan pengguna. Email mungkin sudah terdaftar."]);
    }
    $stmt->close();

// ==============================================================================
// 8. ENDPOINT: MENGAMBIL DAFTAR PENGGUNA
// ==============================================================================
} elseif ($action == 'get_users' && $method == 'GET') {
    $me = inkola_current_user();
    $peran = isset($_GET['peran']) ? $_GET['peran'] : '';

    // Data minimization by role
    if ($peran === '') {
        if (!inkola_is_admin($me['role'])) {
            http_response_code(403);
            echo json_encode(["status" => "error", "message" => "Akses ditolak."]);
            exit;
        }
    }
    
    if ($peran == 'ners') {
        // Semua tenaga kesehatan (selain pasien & admin)
        $sql = "SELECT id, nama_lengkap, is_online FROM users WHERE peran NOT IN ('pasien', 'admin') ORDER BY is_online DESC, nama_lengkap ASC";
    } elseif ($peran == 'pasien') {
        if (!inkola_is_nakes($me['role']) && !inkola_is_admin($me['role'])) {
            http_response_code(403);
            echo json_encode(["status" => "error", "message" => "Akses ditolak."]);
            exit;
        }
        $sql = "SELECT id, nik, nama_lengkap FROM users WHERE peran = 'pasien'";
    } else {
        $sql = "SELECT id, nik, nama_lengkap, jenis_kelamin, email, peran FROM users";
    }
    
    $result = $conn->query($sql);
    $users = [];
    if ($result) {
        while($row = $result->fetch_assoc()) {
            $users[] = $row;
        }
    }
    echo json_encode(["status" => "success", "data" => $users]);

// ==============================================================================
// 9. ENDPOINT: MENGUBAH STATUS ONLINE NERS
// ==============================================================================
} elseif ($action == 'set_status' && $method == 'POST') {
    $me = inkola_current_user();
    $user_id = isset($input['user_id']) ? $input['user_id'] : 0;
    $is_online = isset($input['is_online']) ? $input['is_online'] : 0;

    if (!inkola_is_nakes($me['role'])) {
        http_response_code(403);
        echo json_encode(["status" => "error", "message" => "Akses ditolak."]);
        exit;
    }
    if (intval($user_id) !== intval($me['id']) && !inkola_is_admin($me['role'])) {
        http_response_code(403);
        echo json_encode(["status" => "error", "message" => "Tidak boleh mengubah status user lain."]);
        exit;
    }

    $stmt = $conn->prepare("UPDATE users SET is_online = ? WHERE id = ?");
    $stmt->bind_param("ii", $is_online, $user_id);
    
    if ($stmt->execute()) {
        echo json_encode(["status" => "success", "message" => "Status diperbarui"]);
    } else {
        echo json_encode(["status" => "error", "message" => "Gagal memperbarui status"]);
    }
    $stmt->close();

// ==============================================================================
// 10. ENDPOINT: UPLOAD FOTO KAMERA
// ==============================================================================
} elseif ($action == 'upload_foto' && $method == 'POST') {
    $base64_string = is_array($input) && isset($input['image']) ? strval($input['image']) : '';
    if (trim($base64_string) === '') {
        echo json_encode(["status" => "error", "message" => "Payload gambar kosong."]);
        exit;
    }

    $mime = '';
    $base64_payload = '';
    if (strpos($base64_string, ',') !== false) {
        $parts = explode(',', $base64_string, 2);
        $meta = $parts[0] ?? '';
        $base64_payload = $parts[1] ?? '';
        if (preg_match('/^data:([^;]+);base64$/i', trim($meta), $m)) {
            $mime = strtolower(trim($m[1]));
        }
    } else {
        // Allow raw base64 without data URL prefix
        $base64_payload = $base64_string;
    }

    $base64_payload = preg_replace('/\s+/', '', $base64_payload);
    if ($base64_payload === '') {
        echo json_encode(["status" => "error", "message" => "Data base64 tidak valid."]);
        exit;
    }

    $decode = base64_decode($base64_payload, true);
    if ($decode === false) {
        echo json_encode(["status" => "error", "message" => "Gagal decode gambar (base64)."]);
        exit;
    }

    // Enforce size limit after decode (base64 can inflate request size)
    $maxBytes = 5 * 1024 * 1024; // 5MB
    if (strlen($decode) > $maxBytes) {
        http_response_code(413);
        echo json_encode(["status" => "error", "message" => "Ukuran gambar terlalu besar. Maksimal 5MB."]);
        exit;
    }

    // Validate it is an actual image
    $imgInfo = @getimagesizefromstring($decode);
    if ($imgInfo === false || empty($imgInfo['mime'])) {
        http_response_code(400);
        echo json_encode(["status" => "error", "message" => "File bukan gambar yang valid."]);
        exit;
    }
    $realMime = strtolower(trim(strval($imgInfo['mime'])));
    if (!in_array($realMime, ['image/jpeg', 'image/png', 'image/webp'], true)) {
        http_response_code(400);
        echo json_encode(["status" => "error", "message" => "Format gambar tidak didukung. Gunakan JPG/PNG/WEBP."]);
        exit;
    }

    // Determine extension from validated MIME (prefer real detected mime)
    $ext = 'jpg';
    if ($realMime === 'image/png') $ext = 'png';
    elseif ($realMime === 'image/webp') $ext = 'webp';
    elseif ($realMime === 'image/jpeg') $ext = 'jpg';

    $upload_dir_fs = __DIR__ . '/uploads/';
    $upload_dir_public = 'uploads/';
    if (!is_dir($upload_dir_fs)) {
        if (!mkdir($upload_dir_fs, 0775, true)) {
            echo json_encode(["status" => "error", "message" => "Gagal membuat folder uploads."]);
            exit;
        }
    }
    // Best-effort permission fix for shared hosting
    @chmod($upload_dir_fs, 0777);
    clearstatcache(true, $upload_dir_fs);

    $filename = 'foto_' . time() . '_' . rand(1000, 9999) . '.' . $ext;
    $filepath_fs = $upload_dir_fs . $filename;
    $bytes = @file_put_contents($filepath_fs, $decode);

    if ($bytes !== false && $bytes > 0) {
        $url = 'https://inkola.polkesban.online/' . $upload_dir_public . $filename;
        echo json_encode(["status" => "success", "url" => $url]);
    } else {
        $last = error_get_last();
        $detail = is_array($last) && isset($last['message']) ? strval($last['message']) : '';
        $writable = is_writable($upload_dir_fs);
        echo json_encode([
            "status" => "error",
            "message" => $writable ? "Gagal menyimpan foto di server." : "Folder uploads tidak dapat ditulis oleh server.",
            "detail" => $detail,
            "path" => $upload_dir_fs,
            "writable" => $writable
        ]);
    }

// ==============================================================================
// 11. ENDPOINT: TARIK DATA PROFIL TUNGGAL BERDASARKAN ID
// ==============================================================================
} elseif ($action == 'get_user' && $method == 'GET') {
    $me = inkola_current_user();
    $user_id = isset($_GET['id']) ? intval($_GET['id']) : 0;

    if ($user_id <= 0) {
        echo json_encode(["status" => "error", "message" => "ID Pengguna tidak valid."]);
        exit;
    }

    if (inkola_is_pasien($me['role']) && intval($me['id']) !== intval($user_id)) {
        http_response_code(403);
        echo json_encode(["status" => "error", "message" => "Akses ditolak."]);
        exit;
    }

    try {
        ensure_users_profile_columns($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
        exit;
    }
    
    $stmt = $conn->prepare("SELECT id, nik, nama_lengkap, jenis_kelamin, email, peran, foto_url, no_str, no_sip FROM users WHERE id = ?");
    $stmt->bind_param("i", $user_id);
    $stmt->execute();
    $result = $stmt->get_result();
    
    if ($row = $result->fetch_assoc()) {
        echo json_encode(["status" => "success", "data" => $row]);
    } else {
        echo json_encode(["status" => "error", "message" => "Pengguna tidak ditemukan."]);
    }
    $stmt->close();

// ==============================================================================
// 12. ENDPOINT: UPDATE DATA USER (TERMASUK PASSWORD JIKA DIISI)
// ==============================================================================
} elseif ($action == 'update_user' && $method == 'POST') {
    $me = inkola_current_user();
    $id = isset($input['id']) ? intval($input['id']) : 0;
    $nama = $input['nama_lengkap'] ?? '';
    $nik = $input['nik'] ?? NULL;
    if ($nik !== NULL) {
        $nik = trim(strval($nik));
        if ($nik === '') $nik = NULL;
    }
    $email = $input['email'] ?? '';
    $jenis_kelamin = $input['jenis_kelamin'] ?? NULL;
    $peran = $input['peran'] ?? NULL;
    $password = isset($input['password']) && trim($input['password']) !== '' ? $input['password'] : '';

    // Optional extended profile fields (only update if key exists)
    $hasFotoUrl = is_array($input) && array_key_exists('foto_url', $input);
    $foto_url = $hasFotoUrl ? trim(strval($input['foto_url'] ?? '')) : null;
    if ($hasFotoUrl && $foto_url === '') $foto_url = null;

    $hasNoStr = is_array($input) && array_key_exists('no_str', $input);
    $no_str = $hasNoStr ? trim(strval($input['no_str'] ?? '')) : null;
    if ($hasNoStr && $no_str === '') $no_str = null;

    $hasNoSip = is_array($input) && array_key_exists('no_sip', $input);
    $no_sip = $hasNoSip ? trim(strval($input['no_sip'] ?? '')) : null;
    if ($hasNoSip && $no_sip === '') $no_sip = null;

    if ($id <= 0) {
        echo json_encode(["status" => "error", "message" => "ID Pengguna tidak valid."]);
        exit;
    }

    // Non-admin can only update their own profile and cannot change role.
    if (!inkola_is_admin($me['role'])) {
        if (intval($me['id']) !== intval($id)) {
            http_response_code(403);
            echo json_encode(["status" => "error", "message" => "Tidak boleh mengubah profil user lain."]);
            exit;
        }
        $peran = NULL;
    }

    try {
        ensure_users_profile_columns($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
        exit;
    }

    $set = [];
    $types = '';
    $values = [];

    $set[] = 'nama_lengkap=?';
    $types .= 's';
    $values[] = $nama;

    $set[] = 'nik=?';
    $types .= 's';
    $values[] = $nik;

    $set[] = 'email=?';
    $types .= 's';
    $values[] = $email;

    $set[] = 'jenis_kelamin=?';
    $types .= 's';
    $values[] = $jenis_kelamin;

    if ($peran !== NULL) {
        $set[] = 'peran=?';
        $types .= 's';
        $values[] = $peran;
    }

    if ($hasFotoUrl) {
        $set[] = 'foto_url=?';
        $types .= 's';
        $values[] = $foto_url;
    }

    if ($hasNoStr) {
        $set[] = 'no_str=?';
        $types .= 's';
        $values[] = $no_str;
    }

    if ($hasNoSip) {
        $set[] = 'no_sip=?';
        $types .= 's';
        $values[] = $no_sip;
    }

    if ($password !== '') {
        $hash_pass = password_hash($password, PASSWORD_DEFAULT);
        $set[] = 'password_hash=?';
        $types .= 's';
        $values[] = $hash_pass;
    }

    $types .= 'i';
    $values[] = $id;

    $sql = 'UPDATE users SET ' . implode(', ', $set) . ' WHERE id=?';
    $stmt = $conn->prepare($sql);
    if (!$stmt) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    bind_params_dynamic($stmt, $types, $values);

    try {
        if ($stmt->execute()) {
            echo json_encode(["status" => "success", "message" => "Data berhasil diperbarui."]);
        } else {
            echo json_encode(["status" => "error", "message" => "Gagal memperbarui data."]);
        }
    } catch (mysqli_sql_exception $e) {
        http_response_code(400);
        echo json_encode(["status" => "error", "message" => "Gagal memperbarui data: " . $e->getMessage()]);
    }
    $stmt->close();

// ==============================================================================
// 13. ENDPOINT: HAPUS USER (DARI ADMIN)
// ==============================================================================
} elseif ($action == 'delete_user' && $method == 'POST') {
    $me = inkola_current_user();
    if (!inkola_is_admin($me['role'])) {
        http_response_code(403);
        echo json_encode(["status" => "error", "message" => "Akses ditolak."]);
        exit;
    }
    $id = isset($input['id']) ? intval($input['id']) : 0;
    
    if ($id <= 0) {
        echo json_encode(["status" => "error", "message" => "ID tidak valid."]);
        exit;
    }

    $conn->query("DELETE FROM riwayat_gula_darah WHERE user_id = $id");
    $conn->query("DELETE FROM chat WHERE pengirim_id = $id OR penerima_id = $id");
    $conn->query("DELETE FROM tugas_harian WHERE user_id = $id"); // Hapus tugas terkait
    $conn->query("DELETE FROM skrining_gigi_mulut WHERE user_id = $id"); // Hapus skrining gigi terkait

    $stmt = $conn->prepare("DELETE FROM users WHERE id = ?");
    $stmt->bind_param("i", $id);
    
    if ($stmt->execute()) {
        echo json_encode(["status" => "success", "message" => "Pengguna berhasil dihapus."]);
    } else {
        echo json_encode(["status" => "error", "message" => "Gagal menghapus pengguna."]);
    }
    $stmt->close();

// ==============================================================================
// 14. ENDPOINT BARU: MENGAMBIL TUGAS HARIAN PASIEN
// ==============================================================================
} elseif ($action == 'get_tugas_pasien' || $action == 'get_tugas') {
    $user_id = 0;
    if (isset($input['user_id'])) {
        $user_id = intval($input['user_id']);
    } elseif (isset($_GET['user_id'])) {
        $user_id = intval($_GET['user_id']);
    }
    
    try {
        $stmt = $conn->prepare("SELECT * FROM tugas_harian WHERE user_id = ? ORDER BY waktu_pengingat ASC");
        if (!$stmt) {
            throw new Exception("Prepare failed: " . $conn->error);
        }
        $stmt->bind_param("i", $user_id);
        if (!$stmt->execute()) {
            throw new Exception("Execute failed: " . $stmt->error);
        }
        $result = $stmt->get_result();
        $tugas = [];
        while($row = $result->fetch_assoc()) {
            // Backward-compat for frontend field naming
            if (!isset($row['waktu_tugas']) && isset($row['waktu_pengingat'])) {
                $row['waktu_tugas'] = $row['waktu_pengingat'];
            }
            $tugas[] = $row;
        }
        echo json_encode(["status" => "success", "data" => $tugas]);
        $stmt->close();
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
    }

// ==============================================================================
// 15. ENDPOINT BARU: MENYIMPAN TUGAS HARIAN BARU (DARI NERS ATAU AI)
// ==============================================================================
} elseif ($action == 'save_tugas' && $method == 'POST') {
    $user_id = 0;
    if (isset($input['user_id'])) $user_id = intval($input['user_id']);
    elseif (isset($input['pasien_id'])) $user_id = intval($input['pasien_id']);

    $jenis = isset($input['jenis']) ? $input['jenis'] : 'lainnya';
    $nama_tugas = isset($input['nama_tugas']) ? trim($input['nama_tugas']) : '';
    $deskripsi = isset($input['deskripsi']) ? $input['deskripsi'] : '';
    $waktu_pengingat = isset($input['waktu_tugas']) ? $input['waktu_tugas'] : '';
    $status_aktif = 1;

    if ($user_id <= 0 || $nama_tugas === '') {
        echo json_encode(["status" => "error", "message" => "Payload tidak valid."]);
        exit;
    }

    $getColumnMaxLen = function($table, $column) use ($conn, $dbname) {
        try {
            $q = $conn->prepare("SELECT CHARACTER_MAXIMUM_LENGTH AS max_len FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1");
            if (!$q) return null;
            $q->bind_param("sss", $dbname, $table, $column);
            if (!$q->execute()) { $q->close(); return null; }
            $res = $q->get_result();
            $row = $res ? $res->fetch_assoc() : null;
            $q->close();
            if (!$row || $row['max_len'] === null) return null;
            return intval($row['max_len']);
        } catch (mysqli_sql_exception $e) {
            return null;
        } catch (Exception $e) {
            return null;
        }
    };

    $truncate = function($text, $maxLen) {
        if ($maxLen === null || $maxLen <= 0) return $text;
        $s = (string)$text;
        if (function_exists('mb_strlen') && function_exists('mb_substr')) {
            if (mb_strlen($s, 'UTF-8') <= $maxLen) return $s;
            return mb_substr($s, 0, $maxLen, 'UTF-8');
        }
        if (strlen($s) <= $maxLen) return $s;
        return substr($s, 0, $maxLen);
    };

    // Truncate to actual DB column sizes when possible (prevents 500 on strict DB)
    $namaMax = $getColumnMaxLen('tugas_harian', 'nama_tugas');
    $jenisMax = $getColumnMaxLen('tugas_harian', 'jenis');
    $descMax = $getColumnMaxLen('tugas_harian', 'deskripsi');
    $waktuMax = $getColumnMaxLen('tugas_harian', 'waktu_pengingat');

    // Conservative fallbacks if info_schema not accessible
    if ($namaMax === null) $namaMax = 190;
    if ($jenisMax === null) $jenisMax = 50;
    if ($descMax === null) $descMax = 2000;
    if ($waktuMax === null) $waktuMax = 20;

    $nama_tugas = $truncate($nama_tugas, $namaMax);
    $jenis = $truncate($jenis, $jenisMax);
    $deskripsi = $truncate($deskripsi, $descMax);
    $waktu_pengingat = $truncate($waktu_pengingat, $waktuMax);

    try {
        $stmt = $conn->prepare("INSERT INTO tugas_harian (user_id, jenis, nama_tugas, deskripsi, waktu_pengingat, status_aktif) VALUES (?, ?, ?, ?, ?, ?)");
        if (!$stmt) {
            throw new Exception("Prepare failed: " . $conn->error);
        }
        $stmt->bind_param("issssi", $user_id, $jenis, $nama_tugas, $deskripsi, $waktu_pengingat, $status_aktif);
        if ($stmt->execute()) {
            echo json_encode(["status" => "success", "message" => "Tugas berhasil ditambahkan."]);
        } else {
            echo json_encode(["status" => "error", "message" => "Gagal menambahkan tugas: " . $stmt->error]);
        }
        $stmt->close();
    } catch (mysqli_sql_exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
    }

// ==============================================================================
// 16. ENDPOINT BARU: UPDATE STATUS TUGAS (DICENTANG PASIEN)
// ==============================================================================
} elseif ($action == 'update_tugas_status') {
    // Tangkap data dari Jalur Atas (URL) menggunakan $_GET
    $tugas_id = isset($_GET['id']) ? $_GET['id'] : null;
    $status = isset($_GET['status']) ? $_GET['status'] : null;

    // Validasi super aman
    if ($tugas_id === null || $status === null) {
        echo json_encode(["status" => "error", "message" => "Data URL gagal ditangkap."]);
        exit;
    }

    // Persiapan simpan ke database
    $stmt = $conn->prepare("UPDATE tugas_harian SET status = ? WHERE id = ?");
    if (!$stmt) {
        echo json_encode(["status" => "error", "message" => "DB Error: " . $conn->error]);
        exit;
    }

    // Ubah format menjadi angka murni agar aman masuk database
    $val_status = (int)$status;
    $val_id = (int)$tugas_id;

    $stmt->bind_param("ii", $val_status, $val_id);
    
    if ($stmt->execute()) {
        echo json_encode(["status" => "success", "message" => "Tugas berhasil dikunci ke database lewat URL!"]);
    } else {
        echo json_encode(["status" => "error", "message" => "Gagal eksekusi: " . $stmt->error]);
    }
    $stmt->close();
    
// ==============================================================================
// 17. ENDPOINT BARU: HAPUS TUGAS (OLEH NERS)
// ==============================================================================
} elseif ($action == 'delete_tugas' && $method == 'POST') {
    $tugas_id = $input['id'];

    $stmt = $conn->prepare("DELETE FROM tugas_harian WHERE id = ?");
    $stmt->bind_param("i", $tugas_id);
    
    if ($stmt->execute()) {
        echo json_encode(["status" => "success", "message" => "Tugas dihapus."]);
    } else {
        echo json_encode(["status" => "error", "message" => "Gagal menghapus tugas."]);
    }
    $stmt->close();

// ==============================================================================
// 18. ENDPOINT BARU: SIMPAN SKRINING GIGI & MULUT (DATABASE)
// ==============================================================================
} elseif ($action == 'save_skrining_gigi' && $method == 'POST') {
    $user_id = isset($input['user_id']) ? intval($input['user_id']) : 0;
    $data = isset($input['data']) && is_array($input['data']) ? $input['data'] : null;
    $triase = isset($input['triase']) && is_array($input['triase']) ? $input['triase'] : null;

    if ($user_id <= 0 || $data === null) {
        echo json_encode(["status" => "error", "message" => "Payload tidak valid."]);
        exit;
    }

    try {
        ensure_skrining_gigi_mulut_table($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
        exit;
    }

    $triase_level = is_array($triase) && isset($triase['level']) ? $triase['level'] : null;
    $triase_label = is_array($triase) && isset($triase['label']) ? $triase['label'] : null;
    $triase_note = is_array($triase) && isset($triase['note']) ? $triase['note'] : null;

    $data_json = json_encode($data, JSON_UNESCAPED_UNICODE);
    if ($data_json === false) {
        echo json_encode(["status" => "error", "message" => "Gagal meng-encode data skrining."]);
        exit;
    }

    $stmt = $conn->prepare("INSERT INTO skrining_gigi_mulut (user_id, triase_level, triase_label, triase_note, data_json) VALUES (?, ?, ?, ?, ?)");
    if (!$stmt) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }

    $stmt->bind_param("issss", $user_id, $triase_level, $triase_label, $triase_note, $data_json);
    if (!$stmt->execute()) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Gagal menyimpan skrining: " . $stmt->error]);
        $stmt->close();
        exit;
    }
    $new_id = $stmt->insert_id;
    $stmt->close();

    $q = $conn->prepare("SELECT id, user_id, created_at, triase_level, triase_label, triase_note, data_json, ai_json, ai_updated_at, ai_review_json, ai_review_status, ai_reviewed_by, ai_reviewed_at, selfcare_tasks_accepted_at, selfcare_tasks_accepted_ai_saved_at, selfcare_tasks_accepted_verified_at FROM skrining_gigi_mulut WHERE id = ?");
    $q->bind_param("i", $new_id);
    $q->execute();
    $r = $q->get_result();
    $row = $r->fetch_assoc();
    $q->close();

    $record = null;
    if ($row) {
        $aiObj = null;
        if (!empty($row['ai_json'])) {
            $aiObj = json_decode($row['ai_json'], true);
        }
        $aiReviewObj = null;
        if (!empty($row['ai_review_json'])) {
            $aiReviewObj = json_decode($row['ai_review_json'], true);
        }
        $record = [
            "id" => intval($row['id']),
            "user_id" => intval($row['user_id']),
            "created_at" => $row['created_at'],
            "triase" => [
                "level" => $row['triase_level'],
                "label" => $row['triase_label'],
                "note" => $row['triase_note']
            ],
            "data" => json_decode($row['data_json'], true),
            "ai" => $aiObj,
            "ai_updated_at" => $row['ai_updated_at'],
            "ai_review" => $aiReviewObj,
            "ai_review_status" => $row['ai_review_status'],
            "ai_reviewed_by" => $row['ai_reviewed_by'] ? intval($row['ai_reviewed_by']) : null,
            "ai_reviewed_at" => $row['ai_reviewed_at'],
            "selfcare_tasks_accepted_at" => $row['selfcare_tasks_accepted_at'],
            "selfcare_tasks_accepted_ai_saved_at" => $row['selfcare_tasks_accepted_ai_saved_at'],
            "selfcare_tasks_accepted_verified_at" => $row['selfcare_tasks_accepted_verified_at']
        ];
    }

    echo json_encode(["status" => "success", "message" => "Skrining tersimpan.", "data" => ["last" => $record]]);

// ==============================================================================
// 19. ENDPOINT BARU: AMBIL SKRINING GIGI & MULUT (DATABASE)
// ==============================================================================
} elseif ($action == 'get_skrining_gigi' && $method == 'GET') {
    $user_id = isset($_GET['user_id']) ? intval($_GET['user_id']) : 0;
    if ($user_id <= 0) {
        echo json_encode(["status" => "error", "message" => "user_id tidak valid."]);
        exit;
    }

    try {
        ensure_skrining_gigi_mulut_table($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
        exit;
    }

    $stmt = $conn->prepare("SELECT s.id, s.user_id, s.created_at, s.triase_level, s.triase_label, s.triase_note, s.data_json, s.ai_json, s.ai_updated_at, s.ai_review_json, s.ai_review_status, s.ai_reviewed_by, s.ai_reviewed_at, s.selfcare_tasks_accepted_at, s.selfcare_tasks_accepted_ai_saved_at, s.selfcare_tasks_accepted_verified_at, u.nama_lengkap AS ai_reviewed_by_name FROM skrining_gigi_mulut s LEFT JOIN users u ON s.ai_reviewed_by = u.id WHERE s.user_id = ? ORDER BY s.created_at DESC, s.id DESC LIMIT 20");
    if (!$stmt) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $stmt->bind_param("i", $user_id);
    $stmt->execute();
    $result = $stmt->get_result();

    $history = [];
    while ($row = $result->fetch_assoc()) {
        $aiObj = null;
        if (!empty($row['ai_json'])) {
            $aiObj = json_decode($row['ai_json'], true);
        }
        $aiReviewObj = null;
        if (!empty($row['ai_review_json'])) {
            $aiReviewObj = json_decode($row['ai_review_json'], true);
        }
        $history[] = [
            "id" => intval($row['id']),
            "user_id" => intval($row['user_id']),
            "created_at" => $row['created_at'],
            "triase" => [
                "level" => $row['triase_level'],
                "label" => $row['triase_label'],
                "note" => $row['triase_note']
            ],
            "data" => json_decode($row['data_json'], true),
            "ai" => $aiObj,
            "ai_updated_at" => $row['ai_updated_at'],
            "ai_review" => $aiReviewObj,
            "ai_review_status" => $row['ai_review_status'],
            "ai_reviewed_by" => $row['ai_reviewed_by'] ? intval($row['ai_reviewed_by']) : null,
            "ai_reviewed_at" => $row['ai_reviewed_at'],
            "selfcare_tasks_accepted_at" => $row['selfcare_tasks_accepted_at'],
            "selfcare_tasks_accepted_ai_saved_at" => $row['selfcare_tasks_accepted_ai_saved_at'],
            "selfcare_tasks_accepted_verified_at" => $row['selfcare_tasks_accepted_verified_at'],
            "ai_reviewed_by_name" => isset($row['ai_reviewed_by_name']) ? $row['ai_reviewed_by_name'] : null
        ];
    }
    $stmt->close();

    $last = count($history) > 0 ? $history[0] : null;
    echo json_encode(["status" => "success", "data" => ["last" => $last, "history" => $history]]);

// ==============================================================================
// 20. ENDPOINT BARU: SIMPAN ANALISIS AI UNTUK SKRINING GIGI
// ==============================================================================
} elseif ($action == 'save_skrining_gigi_ai' && $method == 'POST') {
    $skrining_id = isset($input['skrining_id']) ? intval($input['skrining_id']) : 0;
    $user_id = isset($input['user_id']) ? intval($input['user_id']) : 0;
    $hasAiKey = is_array($input) && array_key_exists('ai', $input);
    $aiIsNull = $hasAiKey && $input['ai'] === null;
    $ai = (isset($input['ai']) && is_array($input['ai'])) ? $input['ai'] : null;
    $ai_model = isset($input['ai_model']) ? trim($input['ai_model']) : '';

    if ($skrining_id <= 0 || $user_id <= 0) {
        echo json_encode(["status" => "error", "message" => "Payload tidak valid."]);
        exit;
    }
    if (!$hasAiKey) {
        echo json_encode(["status" => "error", "message" => "Payload tidak valid."]);
        exit;
    }
    if (!$aiIsNull && $ai === null) {
        echo json_encode(["status" => "error", "message" => "Payload AI tidak valid."]);
        exit;
    }

    try {
        ensure_skrining_gigi_mulut_table($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
        exit;
    }

    $aiPayload = null;
    $ai_json = null;
    if (!$aiIsNull) {
        $aiPayload = [
            "model" => $ai_model,
            "saved_at" => date('Y-m-d H:i:s'),
            "result" => $ai
        ];
        $ai_json = json_encode($aiPayload, JSON_UNESCAPED_UNICODE);
        if ($ai_json === false) {
            echo json_encode(["status" => "error", "message" => "Gagal meng-encode AI JSON."]);
            exit;
        }
    }

    // Pastikan skrining milik user yang benar
    $cek = $conn->prepare("SELECT id FROM skrining_gigi_mulut WHERE id = ? AND user_id = ?");
    $cek->bind_param("ii", $skrining_id, $user_id);
    $cek->execute();
    $cekRes = $cek->get_result();
    $exists = $cekRes->fetch_assoc();
    $cek->close();

    if (!$exists) {
        echo json_encode(["status" => "error", "message" => "Data skrining tidak ditemukan."]);
        exit;
    }

    // Jika AI asli diganti, review/verifikasi lama harus di-reset agar tidak mismatch.
    $stmt = $conn->prepare("UPDATE skrining_gigi_mulut SET ai_json = ?, ai_updated_at = " . ($aiIsNull ? "NULL" : "NOW()") . ", ai_review_json = NULL, ai_review_status = NULL, ai_reviewed_by = NULL, ai_reviewed_at = NULL, selfcare_tasks_accepted_at = NULL, selfcare_tasks_accepted_ai_saved_at = NULL, selfcare_tasks_accepted_verified_at = NULL WHERE id = ? AND user_id = ?");
    if (!$stmt) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $stmt->bind_param("sii", $ai_json, $skrining_id, $user_id);
    if (!$stmt->execute()) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Gagal menyimpan AI: " . $stmt->error]);
        $stmt->close();
        exit;
    }
    $stmt->close();

    echo json_encode(["status" => "success", "message" => ($aiIsNull ? "Analisis AI dihapus." : "Analisis AI tersimpan."), "data" => ["ai" => $aiPayload]]);

// ============================================================================
// 21. ENDPOINT BARU: SIMPAN REVIEW/VERIFIKASI AI (Nakes)
// ============================================================================
} elseif ($action == 'save_skrining_gigi_ai_review' && $method == 'POST') {
    $skrining_id = isset($input['skrining_id']) ? intval($input['skrining_id']) : 0;
    $user_id = isset($input['user_id']) ? intval($input['user_id']) : 0;
    $reviewer_id = isset($input['reviewer_id']) ? intval($input['reviewer_id']) : 0;
    $status = isset($input['status']) ? trim(strval($input['status'])) : '';
    $hasReviewKey = is_array($input) && array_key_exists('ai_review', $input);
    $reviewIsNull = $hasReviewKey && $input['ai_review'] === null;
    $ai_review = (isset($input['ai_review']) && is_array($input['ai_review'])) ? $input['ai_review'] : null;

    if ($skrining_id <= 0 || $user_id <= 0 || $reviewer_id <= 0) {
        echo json_encode(["status" => "error", "message" => "Payload tidak valid."]);
        exit;
    }
    if (!$hasReviewKey) {
        echo json_encode(["status" => "error", "message" => "Payload tidak valid."]);
        exit;
    }

    $status = strtolower($status);
    $allowed = ["draft", "verified", "reset"];
    if (!in_array($status, $allowed, true)) {
        echo json_encode(["status" => "error", "message" => "Status review tidak valid."]);
        exit;
    }
    if ($status !== 'reset' && ($reviewIsNull || $ai_review === null)) {
        echo json_encode(["status" => "error", "message" => "Payload AI review tidak valid."]);
        exit;
    }

    try {
        ensure_skrining_gigi_mulut_table($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
        exit;
    }

    // Basic guard: reviewer bukan pasien
    $cekReviewer = $conn->prepare("SELECT id, peran FROM users WHERE id = ? LIMIT 1");
    if (!$cekReviewer) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $cekReviewer->bind_param("i", $reviewer_id);
    $cekReviewer->execute();
    $revRes = $cekReviewer->get_result();
    $revRow = $revRes->fetch_assoc();
    $cekReviewer->close();
    $revRole = $revRow && !empty($revRow['peran']) ? strtolower(trim(strval($revRow['peran']))) : '';
    if (!$revRow || !$revRole || $revRole === 'pasien') {
        echo json_encode(["status" => "error", "message" => "Reviewer tidak valid."]);
        exit;
    }

    // Verifikasi untuk modul ini dilakukan oleh Terapis Gigi (bukan dokter gigi).
    // Draft boleh oleh tenaga kesehatan lain, tetapi verified hanya oleh terapis_gigi (atau admin).
    if ($status === 'verified' && !in_array($revRole, ['terapis_gigi', 'admin'], true)) {
        echo json_encode(["status" => "error", "message" => "Hanya Terapis Gigi yang dapat melakukan verifikasi untuk skrining ini."]);
        exit;
    }

    // Pastikan skrining milik user yang benar
    $cek = $conn->prepare("SELECT id FROM skrining_gigi_mulut WHERE id = ? AND user_id = ?");
    $cek->bind_param("ii", $skrining_id, $user_id);
    $cek->execute();
    $cekRes = $cek->get_result();
    $exists = $cekRes->fetch_assoc();
    $cek->close();
    if (!$exists) {
        echo json_encode(["status" => "error", "message" => "Data skrining tidak ditemukan."]);
        exit;
    }

    if ($status === 'reset') {
        $stmt = $conn->prepare("UPDATE skrining_gigi_mulut SET ai_review_json = NULL, ai_review_status = NULL, ai_reviewed_by = NULL, ai_reviewed_at = NULL WHERE id = ? AND user_id = ?");
        if (!$stmt) {
            http_response_code(500);
            echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
            exit;
        }
        $stmt->bind_param("ii", $skrining_id, $user_id);
        if (!$stmt->execute()) {
            http_response_code(500);
            echo json_encode(["status" => "error", "message" => "Gagal reset review: " . $stmt->error]);
            $stmt->close();
            exit;
        }
        $stmt->close();
    } else {
        $reviewPayload = [
            "model" => "manual_review",
            "saved_at" => date('Y-m-d H:i:s'),
            "result" => $ai_review
        ];
        $ai_review_json = json_encode($reviewPayload, JSON_UNESCAPED_UNICODE);
        if ($ai_review_json === false) {
            echo json_encode(["status" => "error", "message" => "Gagal meng-encode AI review JSON."]);
            exit;
        }

        $stmt = $conn->prepare("UPDATE skrining_gigi_mulut SET ai_review_json = ?, ai_review_status = ?, ai_reviewed_by = ?, ai_reviewed_at = NOW() WHERE id = ? AND user_id = ?");
        if (!$stmt) {
            http_response_code(500);
            echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
            exit;
        }
        $stmt->bind_param("ssiii", $ai_review_json, $status, $reviewer_id, $skrining_id, $user_id);
        if (!$stmt->execute()) {
            http_response_code(500);
            echo json_encode(["status" => "error", "message" => "Gagal menyimpan review: " . $stmt->error]);
            $stmt->close();
            exit;
        }
        $stmt->close();
    }

    // Return data terbaru
    $q = $conn->prepare("SELECT s.id, s.user_id, s.created_at, s.triase_level, s.triase_label, s.triase_note, s.data_json, s.ai_json, s.ai_updated_at, s.ai_review_json, s.ai_review_status, s.ai_reviewed_by, s.ai_reviewed_at, s.selfcare_tasks_accepted_at, s.selfcare_tasks_accepted_ai_saved_at, s.selfcare_tasks_accepted_verified_at, u.nama_lengkap AS ai_reviewed_by_name FROM skrining_gigi_mulut s LEFT JOIN users u ON s.ai_reviewed_by = u.id WHERE s.id = ?");
    if (!$q) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $q->bind_param("i", $skrining_id);
    $q->execute();
    $r = $q->get_result();
    $row = $r->fetch_assoc();
    $q->close();

    $record = null;
    if ($row) {
        $aiObj = null;
        if (!empty($row['ai_json'])) {
            $aiObj = json_decode($row['ai_json'], true);
        }
        $aiReviewObj = null;
        if (!empty($row['ai_review_json'])) {
            $aiReviewObj = json_decode($row['ai_review_json'], true);
        }
        $record = [
            "id" => intval($row['id']),
            "user_id" => intval($row['user_id']),
            "created_at" => $row['created_at'],
            "triase" => [
                "level" => $row['triase_level'],
                "label" => $row['triase_label'],
                "note" => $row['triase_note']
            ],
            "data" => json_decode($row['data_json'], true),
            "ai" => $aiObj,
            "ai_updated_at" => $row['ai_updated_at'],
            "ai_review" => $aiReviewObj,
            "ai_review_status" => $row['ai_review_status'],
            "ai_reviewed_by" => $row['ai_reviewed_by'] ? intval($row['ai_reviewed_by']) : null,
            "ai_reviewed_at" => $row['ai_reviewed_at'],
            "ai_reviewed_by_name" => isset($row['ai_reviewed_by_name']) ? $row['ai_reviewed_by_name'] : null,
            "selfcare_tasks_accepted_at" => $row['selfcare_tasks_accepted_at'],
            "selfcare_tasks_accepted_ai_saved_at" => $row['selfcare_tasks_accepted_ai_saved_at'],
            "selfcare_tasks_accepted_verified_at" => $row['selfcare_tasks_accepted_verified_at']
        ];
    }

    echo json_encode(["status" => "success", "message" => ( $status === 'reset' ? "Review di-reset." : "Review tersimpan."), "data" => ["record" => $record]]);

// ============================================================================
// 22. ENDPOINT BARU: SIMPAN PERSETUJUAN ASUHAN MANDIRI -> TUGAS HARIAN (PASIEN)
// ============================================================================
} elseif ($action == 'save_skrining_gigi_selfcare_accept' && $method == 'POST') {
    $skrining_id = isset($input['skrining_id']) ? intval($input['skrining_id']) : 0;
    $user_id = isset($input['user_id']) ? intval($input['user_id']) : 0;
    $accepted_ai_saved_at = isset($input['accepted_ai_saved_at']) ? trim(strval($input['accepted_ai_saved_at'])) : '';
    $accepted_verified_at = isset($input['accepted_verified_at']) ? trim(strval($input['accepted_verified_at'])) : '';

    if ($skrining_id <= 0 || $user_id <= 0) {
        echo json_encode(["status" => "error", "message" => "Payload tidak valid."]);
        exit;
    }

    try {
        ensure_skrining_gigi_mulut_table($conn);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => $e->getMessage()]);
        exit;
    }

    // Pastikan skrining milik user yang benar
    $cek = $conn->prepare("SELECT id FROM skrining_gigi_mulut WHERE id = ? AND user_id = ?");
    $cek->bind_param("ii", $skrining_id, $user_id);
    $cek->execute();
    $cekRes = $cek->get_result();
    $exists = $cekRes->fetch_assoc();
    $cek->close();
    if (!$exists) {
        echo json_encode(["status" => "error", "message" => "Data skrining tidak ditemukan."]);
        exit;
    }

    $accepted_ai_saved_at = $accepted_ai_saved_at !== '' ? $accepted_ai_saved_at : null;
    $accepted_verified_at = $accepted_verified_at !== '' ? $accepted_verified_at : null;

    $stmt = $conn->prepare("UPDATE skrining_gigi_mulut SET selfcare_tasks_accepted_at = NOW(), selfcare_tasks_accepted_ai_saved_at = ?, selfcare_tasks_accepted_verified_at = ? WHERE id = ? AND user_id = ?");
    if (!$stmt) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $stmt->bind_param("ssii", $accepted_ai_saved_at, $accepted_verified_at, $skrining_id, $user_id);
    if (!$stmt->execute()) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Gagal menyimpan persetujuan: " . $stmt->error]);
        $stmt->close();
        exit;
    }
    $stmt->close();

    $q = $conn->prepare("SELECT s.id, s.user_id, s.created_at, s.triase_level, s.triase_label, s.triase_note, s.data_json, s.ai_json, s.ai_updated_at, s.ai_review_json, s.ai_review_status, s.ai_reviewed_by, s.ai_reviewed_at, s.selfcare_tasks_accepted_at, s.selfcare_tasks_accepted_ai_saved_at, s.selfcare_tasks_accepted_verified_at, u.nama_lengkap AS ai_reviewed_by_name FROM skrining_gigi_mulut s LEFT JOIN users u ON s.ai_reviewed_by = u.id WHERE s.id = ?");
    if (!$q) {
        http_response_code(500);
        echo json_encode(["status" => "error", "message" => "Prepare gagal: " . $conn->error]);
        exit;
    }
    $q->bind_param("i", $skrining_id);
    $q->execute();
    $r = $q->get_result();
    $row = $r->fetch_assoc();
    $q->close();

    $record = null;
    if ($row) {
        $aiObj = null;
        if (!empty($row['ai_json'])) {
            $aiObj = json_decode($row['ai_json'], true);
        }
        $aiReviewObj = null;
        if (!empty($row['ai_review_json'])) {
            $aiReviewObj = json_decode($row['ai_review_json'], true);
        }
        $record = [
            "id" => intval($row['id']),
            "user_id" => intval($row['user_id']),
            "created_at" => $row['created_at'],
            "triase" => [
                "level" => $row['triase_level'],
                "label" => $row['triase_label'],
                "note" => $row['triase_note']
            ],
            "data" => json_decode($row['data_json'], true),
            "ai" => $aiObj,
            "ai_updated_at" => $row['ai_updated_at'],
            "ai_review" => $aiReviewObj,
            "ai_review_status" => $row['ai_review_status'],
            "ai_reviewed_by" => $row['ai_reviewed_by'] ? intval($row['ai_reviewed_by']) : null,
            "ai_reviewed_at" => $row['ai_reviewed_at'],
            "ai_reviewed_by_name" => isset($row['ai_reviewed_by_name']) ? $row['ai_reviewed_by_name'] : null,
            "selfcare_tasks_accepted_at" => $row['selfcare_tasks_accepted_at'],
            "selfcare_tasks_accepted_ai_saved_at" => $row['selfcare_tasks_accepted_ai_saved_at'],
            "selfcare_tasks_accepted_verified_at" => $row['selfcare_tasks_accepted_verified_at']
        ];
    }

    echo json_encode(["status" => "success", "message" => "Persetujuan tersimpan.", "data" => ["record" => $record]]);

} else {
    echo json_encode(["status" => "error", "message" => "Endpoint atau metode tidak valid."]);
}

$conn->close();
?>
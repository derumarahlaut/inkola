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

// Session hardening (best-effort; depends on PHP version/config)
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
session_start();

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

// Konfigurasi Database
$dbCfg = (isset($inkolaConfig['db']) && is_array($inkolaConfig['db'])) ? $inkolaConfig['db'] : [];
$host = isset($dbCfg['host']) ? strval($dbCfg['host']) : "localhost";
$user = isset($dbCfg['user']) ? strval($dbCfg['user']) : "";
$pass = isset($dbCfg['pass']) ? strval($dbCfg['pass']) : "";
$dbname = isset($dbCfg['name']) ? strval($dbCfg['name']) : "";

$conn = new mysqli($host, $user, $pass, $dbname);
if ($conn->connect_error) {
    die(json_encode(["status" => "error", "message" => "Koneksi DB gagal"]));
}

function generate_login_captcha() {
    $a = random_int(1, 9);
    $b = random_int(1, 9);
    $op = random_int(0, 1) === 0 ? '+' : '-';
    if ($op === '-' && $b > $a) {
        $tmp = $a;
        $a = $b;
        $b = $tmp;
    }
    $ans = ($op === '+') ? ($a + $b) : ($a - $b);
    $_SESSION['inkola_login_captcha_answer'] = strval($ans);
    $_SESSION['inkola_login_captcha_issued_at'] = time();
    return "$a $op $b = ?";
}

// Endpoint: GET captcha
if ($_SERVER['REQUEST_METHOD'] === 'GET' && isset($_GET['action']) && $_GET['action'] === 'get_captcha') {
    echo json_encode(["status" => "success", "question" => generate_login_captcha()]);
    $conn->close();
    exit;
}

// Endpoint: POST logout
if ($_SERVER['REQUEST_METHOD'] === 'POST' && isset($_GET['action']) && $_GET['action'] === 'logout') {
    $_SESSION = [];
    if (ini_get('session.use_cookies')) {
        $params = session_get_cookie_params();
        setcookie(session_name(), '', time() - 42000, $params['path'], $params['domain'], $params['secure'], $params['httponly']);
    }
    session_destroy();
    echo json_encode(["status" => "success", "message" => "Logout berhasil."]);
    $conn->close();
    exit;
}

// Menangkap data JSON dari JavaScript
$data = json_decode(file_get_contents("php://input"));

if(isset($data->email) && isset($data->password)) {
    $email = $conn->real_escape_string($data->email);
    $password = $data->password;

    $captcha_answer = isset($data->captcha_answer) ? trim(strval($data->captcha_answer)) : '';
    $expected = isset($_SESSION['inkola_login_captcha_answer']) ? strval($_SESSION['inkola_login_captcha_answer']) : '';
    if ($expected === '') {
        $q = generate_login_captcha();
        echo json_encode(["status" => "error", "message" => "Captcha belum siap. Silakan coba lagi.", "captcha_question" => $q]);
        $conn->close();
        exit;
    }
    if ($captcha_answer === '' || $captcha_answer !== $expected) {
        $q = generate_login_captcha();
        echo json_encode(["status" => "error", "message" => "Captcha salah.", "captcha_question" => $q]);
        $conn->close();
        exit;
    }

    // One-time use captcha
    unset($_SESSION['inkola_login_captcha_answer']);

    // Cari user berdasarkan email
    $sql = "SELECT id, nama_lengkap, peran, password_hash FROM users WHERE email = '$email'";
    $result = $conn->query($sql);

    if ($result && $result->num_rows > 0) {
        $row = $result->fetch_assoc();
        // Verifikasi password hash
        if (password_verify($password, $row['password_hash'])) {
            // Create authenticated session
            if (function_exists('session_regenerate_id')) {
                @session_regenerate_id(true);
            }
            $_SESSION['inkola_user_id'] = intval($row['id']);
            $_SESSION['inkola_user_role'] = strval($row['peran']);
            $_SESSION['inkola_user_name'] = strval($row['nama_lengkap']);
            $_SESSION['inkola_auth_at'] = time();

            echo json_encode([
                "status" => "success",
                "data" => [
                    "id" => $row['id'],
                    "nama_lengkap" => $row['nama_lengkap'],
                    "peran" => $row['peran'] // pasien, ners, atau admin
                ]
            ]);
        } else {
            // Refresh captcha on failed password
            $q = generate_login_captcha();
            echo json_encode(["status" => "error", "message" => "Kata sandi salah."]);
        }
    } else {
        $q = generate_login_captcha();
        echo json_encode(["status" => "error", "message" => "Email tidak terdaftar."]);
    }
} else {
    $q = generate_login_captcha();
    echo json_encode(["status" => "error", "message" => "Data tidak lengkap."]);
}
$conn->close();
?>
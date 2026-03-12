<?php
// Secrets for InKoLa.
// Stored inside webroot due to open_basedir restrictions, but MUST be blocked by NGINX.

return [
    'db' => [
        'host' => 'localhost',
        'user' => 'sql_inkola_polkesban_online',
        'pass' => 'a6cc9c644befa',
        'name' => 'sql_inkola_polkesban_online'
    ],

    // Gemini API key (server-side default). Per-session overrides are supported for Nakes/Admin.
    'gemini_api_key' => 'AIzaSyCENaU7hJ01kRQQDQ-W90F2hkqDTaJBy_0'
];

<?php
/**
 * Plugin Name: HelpCenter Cloudflare Installer
 * Description: Automatically provisions a private HelpCenter Worker on your own Cloudflare account and connects WordPress sign-in.
 * Version: 0.4.0
 * Requires at least: 6.2
 * Requires PHP: 8.0
 * License: GPL-2.0-or-later
 */

if (!defined('ABSPATH')) {
    exit;
}

final class HC_Cloudflare_Support_Bridge {
    private const OPTION = 'hc_cloudflare_support_bridge';
    private const PAGE = 'hc-cloudflare-setup';
    private const AUDIENCE = 'helpcenter-support-api';
    private const ASSERTION_LIFETIME = 60;
    private const SETUP_WORKFLOW = 'self-hosted-setup.yml';
    private const TARGETS = [
        'customer' => '/',
        'agent' => '/agent.html',
        'admin' => '/admin.html',
        'activate' => '/staff-activate.html',
    ];

    public static function boot(): void {
        register_activation_hook(__FILE__, [self::class, 'activate']);
        add_shortcode('hc_support_portal', [self::class, 'shortcode']);
        add_action('admin_menu', [self::class, 'admin_menu']);
        add_action('admin_post_hc_support_configure', [self::class, 'handle_configure']);
        add_action('admin_post_hc_support_verify', [self::class, 'handle_verify']);
        add_action('admin_post_hc_support_portal', [self::class, 'handle_portal_request']);
        add_action('admin_post_nopriv_hc_support_portal', [self::class, 'handle_portal_request']);
        add_action('rest_api_init', [self::class, 'register_rest_routes']);
        add_action('hc_support_cleanup_request_nonce', [self::class, 'cleanup_request_nonce']);
        add_filter('allowed_redirect_hosts', [self::class, 'allowed_redirect_hosts']);
    }

    public static function activate(): void {
        self::ensure_portal_pages();
    }

    /** Create the three first-party portal pages without overwriting site content. */
    private static function ensure_portal_pages(): array {
        $settings = self::settings();
        $saved = is_array($settings['portal_pages'] ?? null) ? $settings['portal_pages'] : [];
        $definitions = [
            'customer' => [
                'slug' => 'help-center',
                'title' => 'Help Center',
                'content' => '<p>Sign in with your store account to contact support and follow your requests.</p>' .
                    "\n[hc_support_portal target=\"customer\" label=\"Open Help Center\"]",
            ],
            'agent' => [
                'slug' => 'support-agent',
                'title' => 'Support Agent Workspace',
                'content' => '<p>Authorized support agents can sign in to their workspace here.</p>' .
                    "\n[hc_support_portal target=\"agent\" label=\"Open Agent Workspace\"]",
            ],
            'admin' => [
                'slug' => 'support-administration',
                'title' => 'Support Administration',
                'content' => '<p>Authorized HelpCenter administrators can open the administration console here.</p>' .
                    "\n[hc_support_portal target=\"admin\" label=\"Open Administration\"]",
            ],
        ];

        $links = [];
        foreach ($definitions as $key => $definition) {
            $page_id = isset($saved[$key]) ? absint($saved[$key]) : 0;
            $page = $page_id ? get_post($page_id) : null;
            if (!$page || $page->post_status === 'trash') {
                $existing = get_page_by_path($definition['slug'], OBJECT, 'page');
                if ($existing && strpos((string) $existing->post_content, '[hc_support_portal') !== false) {
                    $page = $existing;
                } else {
                    $created = wp_insert_post([
                        'post_type' => 'page',
                        'post_status' => 'publish',
                        'post_title' => $definition['title'],
                        'post_name' => $definition['slug'],
                        'post_content' => $definition['content'],
                    ], true);
                    $page = is_wp_error($created) ? null : get_post($created);
                }
            }

            if ($page && $page->post_type === 'page') {
                $saved[$key] = (int) $page->ID;
                $links[$key] = get_permalink($page->ID);
            }
        }

        $settings['portal_pages'] = $saved;
        self::save_settings($settings);
        return $links;
    }

    private static function settings(): array {
        $value = get_option(self::OPTION, []);
        return is_array($value) ? $value : [];
    }

    private static function save_settings(array $settings): void {
        update_option(self::OPTION, $settings, false);
    }

    private static function manifest(): array {
        $file = plugin_dir_path(__FILE__) . 'setup-manifest.json';
        if (!is_file($file)) {
            return [];
        }
        $value = json_decode((string) file_get_contents($file), true);
        return is_array($value) ? $value : [];
    }

    public static function admin_menu(): void {
        add_menu_page(
            __('HelpCenter Cloudflare', 'hc-cloudflare-support'),
            __('HelpCenter', 'hc-cloudflare-support'),
            'manage_options',
            self::PAGE,
            [self::class, 'render_admin_page'],
            'dashicons-cloud',
            58
        );
    }

    public static function allowed_redirect_hosts(array $hosts): array {
        $host = wp_parse_url(self::worker_base_url(), PHP_URL_HOST);
        if (is_string($host) && $host !== '') {
            $hosts[] = strtolower($host);
        }
        return array_values(array_unique($hosts));
    }

    private static function worker_base_url(): string {
        $saved = (string) (self::settings()['worker_base_url'] ?? '');
        $configured = $saved !== ''
            ? $saved
            : (defined('HC_SUPPORT_WORKER_BASE_URL') ? (string) HC_SUPPORT_WORKER_BASE_URL : '');
        $configured = untrailingslashit(esc_url_raw($configured));
        $parts = wp_parse_url($configured);
        $host = isset($parts['host']) ? strtolower((string) $parts['host']) : '';
        $extra_hosts = apply_filters('hc_support_worker_hosts', []);
        $is_workers_dev = str_ends_with($host, '.workers.dev');
        $is_custom_allowed = is_array($extra_hosts) && in_array($host, array_map('strtolower', $extra_hosts), true);

        if (
            !$configured ||
            empty($parts['scheme']) ||
            strtolower((string) $parts['scheme']) !== 'https' ||
            $host === '' ||
            (!$is_workers_dev && !$is_custom_allowed) ||
            isset($parts['user']) ||
            isset($parts['pass']) ||
            isset($parts['query']) ||
            isset($parts['fragment']) ||
            isset($parts['port'])
        ) {
            return '';
        }
        return $configured;
    }

    private static function encryption_key(): string {
        return hash('sha256', wp_salt('auth') . wp_salt('secure_auth') . wp_salt('logged_in'), true);
    }

    private static function encrypt_secret(string $secret): string {
        if (!function_exists('openssl_encrypt')) {
            throw new RuntimeException('OpenSSL is required to protect the WordPress signing secret.');
        }
        $iv = random_bytes(12);
        $tag = '';
        $ciphertext = openssl_encrypt(
            $secret,
            'aes-256-gcm',
            self::encryption_key(),
            OPENSSL_RAW_DATA,
            $iv,
            $tag,
            'hc-cloudflare-bridge-v1',
            16
        );
        if (!is_string($ciphertext) || strlen($tag) !== 16) {
            throw new RuntimeException('The WordPress signing secret could not be encrypted.');
        }
        return base64_encode($iv . $tag . $ciphertext);
    }

    private static function decrypt_secret(string $encrypted): string {
        if (!function_exists('openssl_decrypt')) {
            return '';
        }
        $raw = base64_decode($encrypted, true);
        if (!is_string($raw) || strlen($raw) < 29) {
            return '';
        }
        $iv = substr($raw, 0, 12);
        $tag = substr($raw, 12, 16);
        $ciphertext = substr($raw, 28);
        $plain = openssl_decrypt(
            $ciphertext,
            'aes-256-gcm',
            self::encryption_key(),
            OPENSSL_RAW_DATA,
            $iv,
            $tag,
            'hc-cloudflare-bridge-v1'
        );
        return is_string($plain) ? $plain : '';
    }

    private static function generate_vapid_keypair(): array {
        if (!function_exists('openssl_pkey_new') || !function_exists('openssl_pkey_get_details')) {
            throw new RuntimeException('OpenSSL EC key generation is required for browser notifications.');
        }
        $key = openssl_pkey_new([
            'private_key_type' => OPENSSL_KEYTYPE_EC,
            'curve_name' => 'prime256v1',
        ]);
        if ($key === false) {
            throw new RuntimeException('A VAPID keypair could not be generated.');
        }
        $details = openssl_pkey_get_details($key);
        $ec = is_array($details) ? ($details['ec'] ?? []) : [];
        $x = isset($ec['x']) && is_string($ec['x']) ? $ec['x'] : false;
        $y = isset($ec['y']) && is_string($ec['y']) ? $ec['y'] : false;
        $d = isset($ec['d']) && is_string($ec['d']) ? $ec['d'] : false;
        if (!is_string($x) || !is_string($y) || !is_string($d) || strlen($x) !== 32 || strlen($y) !== 32 || strlen($d) !== 32) {
            throw new RuntimeException('OpenSSL returned an invalid VAPID P-256 keypair.');
        }
        return [
            'public' => self::base64url("\x04" . $x . $y),
            'private' => self::base64url($d),
        ];
    }

    private static function signing_secret(array $settings): string {
        $encrypted = (string) ($settings['hmac_secret_encrypted'] ?? '');
        if ($encrypted !== '') {
            $saved = self::decrypt_secret($encrypted);
            if (strlen($saved) >= 32) {
                return $saved;
            }
        }
        return defined('HC_SUPPORT_HMAC_SECRET') && strlen((string) HC_SUPPORT_HMAC_SECRET) >= 32
            ? (string) HC_SUPPORT_HMAC_SECRET
            : '';
    }

    /**
     * Register a server-to-server endpoint for the current customer's WooCommerce orders.
     * Browser requests cannot call this endpoint directly: it requires a short-lived
     * HMAC signed by the private HelpCenter Worker using the WordPress bridge secret.
     */
    public static function register_rest_routes(): void {
        register_rest_route('hc-support/v1', '/customer/orders', [
            'methods' => WP_REST_Server::CREATABLE,
            'callback' => [self::class, 'rest_customer_orders'],
            'permission_callback' => [self::class, 'authorize_customer_orders_request'],
        ]);
    }

    public static function cleanup_request_nonce($option_name): void {
        if (is_string($option_name) && preg_match('/^hc_wp_order_nonce_[a-f0-9]{64}$/', $option_name)) {
            delete_option($option_name);
        }
    }

    public static function authorize_customer_orders_request(WP_REST_Request $request) {
        if ($request->get_method() !== 'POST' || $request->get_route() !== '/hc-support/v1/customer/orders') {
            return new WP_Error('hc_invalid_worker_request', __('The signed HelpCenter request is invalid.', 'hc-cloudflare-support'), ['status' => 401]);
        }

        $timestamp = (string) $request->get_header('x-hc-timestamp');
        $nonce = (string) $request->get_header('x-hc-nonce');
        $signature = (string) $request->get_header('x-hc-signature');
        if (
            !preg_match('/^[0-9]{10}$/', $timestamp) ||
            !preg_match('/^[A-Za-z0-9_-]{24,128}$/', $nonce) ||
            !preg_match('/^[A-Za-z0-9_-]{40,64}$/', $signature) ||
            abs(time() - (int) $timestamp) > 60
        ) {
            return new WP_Error('hc_expired_worker_request', __('The signed HelpCenter request has expired.', 'hc-cloudflare-support'), ['status' => 401]);
        }

        $body = $request->get_body();
        if (!is_string($body) || strlen($body) > 8192) {
            return new WP_Error('hc_invalid_worker_body', __('The HelpCenter order request is invalid.', 'hc-cloudflare-support'), ['status' => 400]);
        }
        $secret = self::signing_secret(self::settings());
        if (strlen($secret) < 32) {
            return new WP_Error('hc_worker_secret_unavailable', __('The HelpCenter bridge is not configured.', 'hc-cloudflare-support'), ['status' => 503]);
        }

        $canonical = implode("\n", [
            'POST',
            '/hc-support/v1/customer/orders',
            $timestamp,
            $nonce,
            hash('sha256', $body),
        ]);
        $expected = self::base64url(hash_hmac('sha256', $canonical, $secret, true));
        if (!hash_equals($expected, $signature)) {
            return new WP_Error('hc_invalid_worker_signature', __('The signed HelpCenter request could not be verified.', 'hc-cloudflare-support'), ['status' => 401]);
        }

        // add_option uses the database's unique option_name key, which makes nonce
        // consumption atomic across concurrent WordPress requests.
        $nonce_option = 'hc_wp_order_nonce_' . hash('sha256', $nonce);
        if (!add_option($nonce_option, (int) $timestamp, '', 'no')) {
            return new WP_Error('hc_replayed_worker_request', __('This HelpCenter request has already been used.', 'hc-cloudflare-support'), ['status' => 401]);
        }
        wp_schedule_single_event(time() + 300, 'hc_support_cleanup_request_nonce', [$nonce_option]);
        return true;
    }

    /**
     * Match the original HCK customer create-ticket.php category source:
     * hck_ticket_categories is a comma-separated list of labels, converted
     * to sanitize_title values for the form. The original form fallback is
     * deliberately kept distinct from the helper's extra HelpCenter alias.
     */
    private static function customer_ticket_categories(): array {
        global $wpdb;
        $table = $wpdb->prefix . 'hck_ticket_settings';
        $raw = $wpdb->get_var($wpdb->prepare(
            "SELECT setting_value FROM {$table} WHERE setting_key = %s LIMIT 1",
            'hck_ticket_categories'
        ));
        if (!is_string($raw) || trim($raw) === '') {
            $raw = 'Pre-Sale Question, Order Related, Technical Issue, Return / Refund, Other, HelpCenter';
        }

        $categories = [];
        foreach (explode(',', $raw) as $entry) {
            $label = trim(sanitize_text_field($entry));
            if ($label === '' || strlen($label) > 80) {
                continue;
            }
            $slug = sanitize_title($label);
            if ($slug === '' || isset($categories[$slug])) {
                continue;
            }
            $categories[$slug] = $label;
            if (count($categories) >= 50) {
                break;
            }
        }

        if (!$categories) {
            $categories = [
                'pre-sale-question' => 'Pre-Sale Question',
                'order-related' => 'Order Related',
                'technical-issue' => 'Technical Issue',
                'return-refund' => 'Return / Refund',
                'other' => 'Other',
            ];
        }
        // Match the legacy HCK helper: this system category is always available.
        if (!isset($categories['helpcenter'])) {
            if (count($categories) >= 50) {
                array_pop($categories);
            }
            $categories['helpcenter'] = 'HelpCenter';
        }

        $items = [];
        foreach ($categories as $value => $label) {
            $items[] = ['value' => $value, 'label' => $label];
        }
        return $items;
    }

    /** Read the same attachment limits and extension allow-list used by HCK uploads. */
    private static function customer_ticket_attachment_policy(): array {
        global $wpdb;
        $table = $wpdb->prefix . 'hck_ticket_settings';
        $max_raw = $wpdb->get_var($wpdb->prepare(
            "SELECT setting_value FROM {$table} WHERE setting_key = %s LIMIT 1",
            'hck_max_attachment_size'
        ));
        $types_raw = $wpdb->get_var($wpdb->prepare(
            "SELECT setting_value FROM {$table} WHERE setting_key = %s LIMIT 1",
            'hck_allowed_file_types'
        ));

        $configured_max = $max_raw === null || $max_raw === '' ? 10 : (int) $max_raw;
        // The current private scanner pipeline buffers one file at a time and is
        // deliberately capped at 10 MB. Return the effective limit, not a larger
        // WordPress value that the support Worker cannot safely accept yet.
        $max_mb = max(1, min(10, $configured_max));

        $raw_types = is_string($types_raw) && trim($types_raw) !== ''
            ? $types_raw
            : 'jpg,jpeg,png,webp,pdf,zip,doc,docx';
        $blocked = [
            'php', 'php3', 'php4', 'php5', 'php7', 'php8', 'phtml', 'pht', 'phar', 'phps',
            'cgi', 'pl', 'py', 'sh', 'bash', 'exe', 'dll', 'bat', 'cmd', 'com', 'msi',
            'js', 'mjs', 'html', 'htm', 'xhtml', 'svg', 'swf', 'jar', 'vbs', 'htaccess', 'ini',
        ];
        $supported = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'pdf', 'zip', 'doc', 'docx', 'txt'];
        $allowed = [];
        foreach (explode(',', strtolower($raw_types)) as $extension) {
            $extension = trim($extension);
            if (
                !preg_match('/^[a-z0-9]{1,10}$/', $extension) ||
                in_array($extension, $blocked, true) ||
                !in_array($extension, $supported, true) ||
                in_array($extension, $allowed, true)
            ) {
                continue;
            }
            $allowed[] = $extension;
            if (count($allowed) >= 50) {
                break;
            }
        }

        return [
            'maxFileSizeMb' => $max_mb,
            'allowedExtensions' => $allowed,
        ];
    }

    public static function rest_customer_orders(WP_REST_Request $request) {
        $body = $request->get_json_params();
        $raw_user_id = is_array($body) ? (string) ($body['userId'] ?? '') : '';
        $user_id = filter_var($raw_user_id, FILTER_VALIDATE_INT);
        if (!preg_match('/^[1-9][0-9]{0,17}$/', $raw_user_id) || $user_id === false || $user_id < 1) {
            return new WP_Error('hc_invalid_customer', __('The customer identity is invalid.', 'hc-cloudflare-support'), ['status' => 400]);
        }
        $user = get_user_by('id', $user_id);
        if (!$user instanceof WP_User || !$user->exists()) {
            return new WP_Error('hc_customer_not_found', __('The customer account could not be found.', 'hc-cloudflare-support'), ['status' => 404]);
        }

        $orders = [];
        if (function_exists('wc_get_orders')) {
            try {
                $orders = wc_get_orders([
                    'customer_id' => (int) $user_id,
                    'limit' => 30,
                    'orderby' => 'date',
                    'order' => 'DESC',
                    'return' => 'objects',
                ]);
            } catch (Throwable $error) {
                return new WP_Error('hc_order_lookup_failed', __('The customer order history could not be loaded.', 'hc-cloudflare-support'), ['status' => 503]);
            }
        }

        $result = [];
        if (is_array($orders)) {
            foreach ($orders as $order) {
                if (
                    !is_object($order) ||
                    !method_exists($order, 'get_id') ||
                    !method_exists($order, 'get_customer_id') ||
                    (int) $order->get_customer_id() !== (int) $user_id
                ) {
                    continue;
                }

                $item_name = '';
                $item_image = null;
                $line_items = [];
                if (method_exists($order, 'get_items')) {
                    foreach ((array) $order->get_items('line_item') as $order_item) {
                        if (!is_object($order_item)) {
                            continue;
                        }

                        $line_name = method_exists($order_item, 'get_name')
                            ? sanitize_text_field((string) $order_item->get_name())
                            : '';
                        if ($line_name === '') {
                            continue;
                        }
                        $line_quantity = method_exists($order_item, 'get_quantity')
                            ? max(1, min(999, absint($order_item->get_quantity())))
                            : 1;
                        $line_image = null;
                        if (method_exists($order_item, 'get_product')) {
                            $product = $order_item->get_product();
                            if (is_object($product) && method_exists($product, 'get_image_id')) {
                                $image_id = (int) $product->get_image_id();
                                $image_url = $image_id > 0 ? wp_get_attachment_image_url($image_id, 'thumbnail') : false;
                                if (is_string($image_url) && wp_parse_url($image_url, PHP_URL_SCHEME) === 'https') {
                                    $line_image = esc_url_raw($image_url);
                                }
                            }
                        }

                        // Retain the first item fields for the compact customer order picker.
                        if ($item_name === '') {
                            $item_name = $line_name;
                            $item_image = $line_image;
                        }
                        $line_items[] = [
                            'name' => $line_name,
                            'quantity' => $line_quantity,
                            'image' => $line_image,
                        ];
                        if (count($line_items) >= 30) {
                            break;
                        }
                    }
                }

                $created = method_exists($order, 'get_date_created') ? $order->get_date_created() : null;
                $date = is_object($created) && method_exists($created, 'date') ? $created->date('c') : null;
                $total = method_exists($order, 'get_total') ? (string) wc_format_decimal($order->get_total(), 2) : '0.00';
                $result[] = [
                    'id' => (string) $order->get_id(),
                    'number' => method_exists($order, 'get_order_number') ? sanitize_text_field((string) $order->get_order_number()) : (string) $order->get_id(),
                    'status' => method_exists($order, 'get_status') ? sanitize_key((string) $order->get_status()) : '',
                    'date' => is_string($date) ? $date : null,
                    'total' => $total,
                    'currency' => method_exists($order, 'get_currency') ? sanitize_text_field((string) $order->get_currency()) : '',
                    'itemName' => $item_name,
                    'itemImage' => $item_image,
                    'items' => $line_items,
                ];
                if (count($result) >= 30) {
                    break;
                }
            }
        }

        return rest_ensure_response([
            'orders' => $result,
            'categories' => self::customer_ticket_categories(),
            'attachmentPolicy' => self::customer_ticket_attachment_policy(),
        ]);
    }

    private static function base64url(string $value): string {
        return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
    }

    private static function issuer(): string {
        if (empty(self::settings()['worker_base_url']) && defined('HC_SUPPORT_ASSERTION_ISSUER')) {
            $issuer = trim((string) HC_SUPPORT_ASSERTION_ISSUER);
        } else {
            $host = wp_parse_url(home_url('/'), PHP_URL_HOST);
            $issuer = 'wordpress:' . (is_string($host) ? strtolower($host) : '');
        }
        if (!preg_match('/^wordpress:[a-z0-9.-]{1,253}$/', $issuer)) {
            throw new RuntimeException('The WordPress identity issuer is invalid.');
        }
        return $issuer;
    }

    private static function email_verified(WP_User $user, array $settings): bool {
        $verified = false;
        $meta_key = sanitize_key((string) ($settings['email_verified_meta_key'] ?? ''));
        if ($meta_key !== '') {
            $value = get_user_meta($user->ID, $meta_key, true);
            if (is_bool($value)) {
                $verified = $value;
            } elseif (is_numeric($value)) {
                $verified = (int) $value === 1;
            } elseif (is_string($value)) {
                $verified = in_array(strtolower(trim($value)), ['1', 'true', 'yes', 'verified'], true);
            }
        } elseif (!empty($settings['trust_existing_wordpress_emails'])) {
            $verified = true;
        }

        return (bool) apply_filters('hc_support_email_verified', $verified, $user);
    }

    private static function create_assertion(WP_User $user, string $secret, array $settings): array {
        $now = time();
        $payload = [
            'iss' => self::issuer(),
            'aud' => defined('HC_SUPPORT_ASSERTION_AUDIENCE')
                ? (string) HC_SUPPORT_ASSERTION_AUDIENCE
                : self::AUDIENCE,
            'sub' => (string) $user->ID,
            'iat' => $now,
            'exp' => $now + self::ASSERTION_LIFETIME,
            'nonce' => self::base64url(random_bytes(32)),
            'email' => sanitize_email((string) $user->user_email),
            'email_verified' => self::email_verified($user, $settings),
            'name' => sanitize_text_field((string) $user->display_name),
        ];
        $json = wp_json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if (!is_string($json) || $json === '') {
            throw new RuntimeException('Could not encode the identity assertion.');
        }
        $encoded_payload = self::base64url($json);
        return [
            'payload' => $encoded_payload,
            'signature' => self::base64url(hash_hmac('sha256', $encoded_payload, $secret, true)),
        ];
    }

    private static function nonce_action(string $target, string $invite = ''): string {
        return 'hc_support_portal_' . $target . ($invite !== '' ? '_' . hash('sha256', $invite) : '');
    }

    public static function shortcode($attributes = []): string {
        $attributes = shortcode_atts([
            'target' => 'customer',
            'label' => 'Open HelpCenter',
            'class' => 'hc-support-portal-link',
            'invite' => '',
        ], is_array($attributes) ? $attributes : [], 'hc_support_portal');

        $target = sanitize_key((string) $attributes['target']);
        $invite = '';
        // Staff invitation links open the existing WordPress staff portal with
        // ?invite=<token>. Turn that portal CTA into a nonce-protected activation
        // handoff so the Worker receives the signed identity assertion.
        if ($target === 'agent' && isset($_GET['invite'])) {
            $invite = sanitize_text_field(wp_unslash($_GET['invite']));
            if (!preg_match('/^[A-Za-z0-9_-]{40,64}$/', $invite)) {
                return '';
            }
            $target = 'activate';
        }
        if (!isset(self::TARGETS[$target])) {
            return '';
        }
        $query = ['action' => 'hc_support_portal', 'target' => $target];
        if ($target === 'activate') {
            if ($invite === '') {
                $invite = (string) $attributes['invite'];
            }
            if (!preg_match('/^[A-Za-z0-9_-]{40,64}$/', $invite)) {
                return '';
            }
            $query['token'] = $invite;
        }
        $url = add_query_arg($query, admin_url('admin-post.php'));
        $url = wp_nonce_url($url, self::nonce_action($target, $query['token'] ?? ''));
        $class = sanitize_html_class((string) $attributes['class']);
        $label = $target === 'activate'
            ? 'Continue to activate staff invitation'
            : (trim(wp_strip_all_tags((string) $attributes['label'])) ?: 'Open HelpCenter');
        return sprintf(
            '<a class="%1$s" href="%2$s">%3$s</a>',
            esc_attr($class),
            esc_url($url),
            esc_html($label)
        );
    }

    public static function handle_portal_request(): void {
        nocache_headers();
        header('Cache-Control: no-store, private, max-age=0');
        header('Pragma: no-cache');
        header('Referrer-Policy: no-referrer');

        if (!is_user_logged_in()) {
            auth_redirect();
            exit;
        }
        $settings = self::settings();
        $worker_base = self::worker_base_url();
        $secret = self::signing_secret($settings);
        if ($worker_base === '' || strlen($secret) < 32) {
            wp_die(
                esc_html__('HelpCenter has not been configured yet. Open the HelpCenter menu in WordPress and click Configure.', 'hc-cloudflare-support'),
                503
            );
        }

        $target = isset($_GET['target']) ? sanitize_key(wp_unslash($_GET['target'])) : '';
        if (!isset(self::TARGETS[$target])) {
            wp_die(esc_html__('Invalid HelpCenter destination.', 'hc-cloudflare-support'), 400);
        }
        $invite = '';
        if ($target === 'activate') {
            $invite = isset($_GET['token']) ? (string) wp_unslash($_GET['token']) : '';
            if (!preg_match('/^[A-Za-z0-9_-]{40,64}$/', $invite)) {
                wp_die(esc_html__('The staff invitation link is invalid.', 'hc-cloudflare-support'), 400);
            }
        }
        check_admin_referer(self::nonce_action($target, $invite));

        $user = wp_get_current_user();
        if (!$user instanceof WP_User || !$user->exists() || (int) $user->ID < 1) {
            wp_die(esc_html__('A valid WordPress account is required.', 'hc-cloudflare-support'), 401);
        }

        try {
            $assertion = self::create_assertion($user, $secret, $settings);
        } catch (Throwable $error) {
            wp_die(
                esc_html__('A secure HelpCenter sign-in assertion could not be created. Check the bridge configuration and try again.', 'hc-cloudflare-support'),
                503
            );
        }

        $destination = $worker_base . self::TARGETS[$target];
        if ($target === 'activate') {
            $destination = add_query_arg('token', $invite, $destination);
        }
        // A fragment is not sent in HTTP requests or Referer headers. The Worker
        // removes it from browser history before exchanging the one-time assertion.
        $destination .= '#hc_assertion=' . rawurlencode((string) wp_json_encode($assertion));
        wp_safe_redirect($destination, 302, 'HelpCenter Cloudflare Bridge');
        exit;
    }

    private static function remote(string $url, array $args = []): array {
        $defaults = [
            'timeout' => 25,
            'redirection' => 0,
            'reject_unsafe_urls' => true,
            'headers' => ['Accept' => 'application/json'],
        ];
        $response = wp_remote_request($url, array_replace_recursive($defaults, $args));
        if (is_wp_error($response)) {
            throw new RuntimeException('Could not connect to the setup service: ' . $response->get_error_message());
        }
        $code = (int) wp_remote_retrieve_response_code($response);
        $body = json_decode((string) wp_remote_retrieve_body($response), true);
        if ($code < 200 || $code >= 300) {
            $message = '';
            if (is_array($body) && isset($body['message']) && is_string($body['message'])) {
                $message = $body['message'];
            } elseif (is_array($body) && isset($body['errors'][0]['message'])) {
                $message = (string) $body['errors'][0]['message'];
            }
            throw new RuntimeException($message !== '' ? $message : 'The setup service rejected the request (HTTP ' . $code . ').');
        }
        return is_array($body) ? $body : [];
    }

    private static function cloudflare_request(string $token, string $method, string $path, ?array $body = null): array {
        $args = [
            'method' => $method,
            'headers' => [
                'Authorization' => 'Bearer ' . $token,
                'Content-Type' => 'application/json',
            ],
        ];
        if ($body !== null) {
            $args['body'] = wp_json_encode($body);
        }
        $result = self::remote('https://api.cloudflare.com/client/v4' . $path, $args);
        if (($result['success'] ?? false) !== true) {
            $message = isset($result['errors'][0]['message']) ? (string) $result['errors'][0]['message'] : 'Cloudflare rejected the API request.';
            throw new RuntimeException($message);
        }
        return is_array($result['result'] ?? null) ? $result['result'] : [];
    }

    private static function github_request(string $token, string $method, string $path, ?array $body = null): array {
        $args = [
            'method' => $method,
            'headers' => [
                'Authorization' => 'Bearer ' . $token,
                'Accept' => 'application/vnd.github+json',
                'X-GitHub-Api-Version' => '2022-11-28',
                'Content-Type' => 'application/json',
            ],
        ];
        if ($body !== null) {
            $args['body'] = wp_json_encode($body);
        }
        $result = self::remote('https://api.github.com' . $path, $args);
        return $result;
    }

    private static function github_repository_parts(string $repository): array {
        if (!preg_match('/^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/', $repository, $matches)) {
            throw new RuntimeException('Enter the GitHub repository as owner/repository.');
        }
        return [$matches[1], $matches[2]];
    }

    private static function github_headers_for_secrets(string $token, string $owner, string $repository): array {
        if (!function_exists('sodium_crypto_box_seal')) {
            throw new RuntimeException('The PHP sodium extension is required to configure GitHub Actions secrets securely.');
        }
        $key = self::github_request($token, 'GET', '/repos/' . rawurlencode($owner) . '/' . rawurlencode($repository) . '/actions/secrets/public-key');
        if (empty($key['key']) || empty($key['key_id'])) {
            throw new RuntimeException('GitHub did not return its repository secrets encryption key.');
        }
        $public_key = base64_decode((string) $key['key'], true);
        if (!is_string($public_key) || strlen($public_key) !== SODIUM_CRYPTO_BOX_PUBLICKEYBYTES) {
            throw new RuntimeException('GitHub returned an invalid secrets encryption key.');
        }
        return [$key['key_id'], $public_key];
    }

    private static function set_github_secret(
        string $token,
        string $owner,
        string $repository,
        string $name,
        string $value,
        string $key_id,
        string $public_key
    ): void {
        $encrypted = sodium_crypto_box_seal($value, $public_key);
        self::github_request(
            $token,
            'PUT',
            '/repos/' . rawurlencode($owner) . '/' . rawurlencode($repository) . '/actions/secrets/' . rawurlencode($name),
            [
                'encrypted_value' => base64_encode($encrypted),
                'key_id' => $key_id,
            ]
        );
    }

    private static function set_github_variable(
        string $token,
        string $owner,
        string $repository,
        string $name,
        string $value
    ): void {
        $base = '/repos/' . rawurlencode($owner) . '/' . rawurlencode($repository) . '/actions/variables';
        try {
            self::github_request($token, 'GET', $base . '/' . rawurlencode($name));
        } catch (Throwable $error) {
            if (strpos($error->getMessage(), 'HTTP 404') !== false) {
                self::github_request($token, 'POST', $base, ['name' => $name, 'value' => $value]);
                return;
            }
            throw $error;
        }
        self::github_request($token, 'PATCH', $base . '/' . rawurlencode($name), ['name' => $name, 'value' => $value]);
    }

    /**
     * Read the current public Actions run for this installation.
     * Private repositories may not expose run metadata without a token; in that
     * case the Worker health check remains the fallback.
     */
    private static function workflow_progress(array $settings): array {
        $repository = trim((string) ($settings['github_repository'] ?? ''));
        $started_at = (int) ($settings['setup_started_at'] ?? 0);
        if ($repository === '' || $started_at < 1) {
            return [];
        }
        $cache_key = 'hc_cf_run_' . md5($repository . '|' . $started_at);
        $cached = get_transient($cache_key);
        if (is_array($cached)) {
            return $cached;
        }

        try {
            [$owner, $repo] = self::github_repository_parts($repository);
            $github_token = self::decrypt_secret((string) ($settings['github_token_encrypted'] ?? ''));
            $api_headers = [
                'Accept' => 'application/vnd.github+json',
                'X-GitHub-Api-Version' => '2022-11-28',
                'User-Agent' => 'HelpCenter-WordPress-Bridge',
            ];
            if ($github_token !== '') {
                $api_headers['Authorization'] = 'Bearer ' . $github_token;
            }

            $workflow = rawurlencode(self::SETUP_WORKFLOW);
            $url = 'https://api.github.com/repos/' . rawurlencode($owner) . '/' .
                rawurlencode($repo) . '/actions/workflows/' . $workflow . '/runs?per_page=10';
            $payload = self::remote($url, [
                'method' => 'GET',
                'headers' => $api_headers,
            ]);
            $runs = is_array($payload['workflow_runs'] ?? null) ? $payload['workflow_runs'] : [];
            $branch = (string) ($settings['github_default_branch'] ?? '');
            $stored_run_id = absint($settings['last_setup_run_id'] ?? 0);
            if ($stored_run_id > 0) {
                try {
                    $stored_run = self::remote(
                        'https://api.github.com/repos/' . rawurlencode($owner) . '/' .
                            rawurlencode($repo) . '/actions/runs/' . $stored_run_id,
                        [
                            'method' => 'GET',
                            'headers' => $api_headers,
                        ]
                    );
                    if (is_array($stored_run) &&
                        ($stored_run['event'] ?? '') === 'workflow_dispatch' &&
                        ($stored_run['path'] ?? '') === '.github/workflows/' . self::SETUP_WORKFLOW &&
                        ($branch === '' || ($stored_run['head_branch'] ?? '') === $branch)) {
                        $runs[] = $stored_run;
                    }
                } catch (Throwable $ignored) {
                    // Fall back to the recent workflow runs collection.
                }
            }
            $candidates = [];

            foreach ($runs as $run) {
                if (!is_array($run) ||
                    ($run['event'] ?? '') !== 'workflow_dispatch' ||
                    ($run['path'] ?? '') !== '.github/workflows/' . self::SETUP_WORKFLOW) {
                    continue;
                }
                if ($branch !== '' && ($run['head_branch'] ?? '') !== $branch) {
                    continue;
                }
                $is_stored_run = $stored_run_id > 0 && (int) ($run['id'] ?? 0) === $stored_run_id;
                $created_at = strtotime((string) ($run['created_at'] ?? ''));
                if (!$is_stored_run && (!$created_at || $created_at < ($started_at - 180))) {
                    continue;
                }
                $candidates[] = $run;
            }

            if (!$candidates) {
                set_transient($cache_key, [], 20);
                return [];
            }
            usort($candidates, static function (array $a, array $b): int {
                return strcmp((string) ($b['created_at'] ?? ''), (string) ($a['created_at'] ?? ''));
            });
            $run = $candidates[0];
            $progress = [
                'id' => (int) ($run['id'] ?? 0),
                'run_number' => (int) ($run['run_number'] ?? 0),
                'status' => (string) ($run['status'] ?? ''),
                'conclusion' => (string) ($run['conclusion'] ?? ''),
                'html_url' => (string) ($run['html_url'] ?? ''),
                'current_step' => '',
                'failed_step' => '',
            ];

            if ($progress['id'] > 0 && (
                $progress['status'] === 'in_progress' ||
                ($progress['status'] === 'completed' && $progress['conclusion'] !== 'success')
            )) {
                try {
                    $jobs_url = 'https://api.github.com/repos/' . rawurlencode($owner) . '/' .
                        rawurlencode($repo) . '/actions/runs/' . $progress['id'] . '/jobs?per_page=30';
                    $jobs_payload = self::remote($jobs_url, [
                        'method' => 'GET',
                        'headers' => $api_headers,
                    ]);
                    foreach (($jobs_payload['jobs'] ?? []) as $job) {
                        foreach (($job['steps'] ?? []) as $step) {
                            if (!is_array($step)) {
                                continue;
                            }
                            if (($step['conclusion'] ?? '') === 'failure' && $progress['failed_step'] === '') {
                                $progress['failed_step'] = (string) ($step['name'] ?? 'An unknown workflow step');
                            }
                            if (($step['status'] ?? '') === 'in_progress') {
                                $progress['current_step'] = (string) ($step['name'] ?? '');
                            }
                        }
                    }
                } catch (Throwable $ignored) {
                    // Preserve the run status even if GitHub's jobs endpoint is unavailable.
                }
            }

            set_transient($cache_key, $progress, 20);
            return $progress;
        } catch (Throwable $error) {
            // Do not make GitHub status lookup a hard dependency for Worker health verification.
            set_transient($cache_key, [], 20);
            return [];
        }
    }

    private static function wordpress_slug(): string {
        $host = (string) wp_parse_url(home_url('/'), PHP_URL_HOST);
        $slug = strtolower((string) preg_replace('/[^a-z0-9]+/i', '-', $host));
        $slug = trim(substr($slug, 0, 22), '-');
        return $slug !== '' ? $slug : 'site';
    }

    private static function random_suffix(): string {
        return strtolower(wp_generate_password(7, false, false));
    }

    private static function cloudflare_preflight(string $token, string $account_id): void {
        $base = '/accounts/' . rawurlencode($account_id);
        $checks = [
            [$base . '/d1/database?per_page=1', 'D1: Write', 'D1 database access'],
            [$base . '/r2/buckets?per_page=1', 'Workers R2 Storage: Write', 'R2 bucket access'],
            [$base . '/queues?page=1&per_page=1', 'Queues: Write', 'Queue access'],
            [$base . '/workers/scripts', 'Workers Scripts: Write or Workers Admin', 'Worker deployment access'],
            [$base . '/ai/models/search?search=' . rawurlencode('@cf/meta/llama-3.1-8b-instruct') . '&per_page=1', 'Workers AI: Read', 'Workers AI model access'],
        ];

        foreach ($checks as [$route, $permission, $purpose]) {
            try {
                self::cloudflare_request($token, 'GET', $route);
            } catch (Throwable $error) {
                throw new RuntimeException(
                    'Cloudflare credential check failed for ' . $purpose .
                    '. Create an API token with Account scope for the exact Account ID entered above and grant ' .
                    $permission . '. Do not use a Global API Key. Details: ' . $error->getMessage()
                );
            }
        }
    }

    private static function cloudflare_named_resources(
        string $token,
        string $account_id,
        string $d1_name,
        string $r2_name,
        string $queue_name
    ): array {
        $base = '/accounts/' . rawurlencode($account_id);
        $d1 = self::cloudflare_request(
            $token,
            'GET',
            $base . '/d1/database?name=' . rawurlencode($d1_name) . '&per_page=100'
        );
        $r2 = self::cloudflare_request(
            $token,
            'GET',
            $base . '/r2/buckets?name_contains=' . rawurlencode($r2_name) . '&per_page=1000'
        );

        $queue_found = false;
        for ($page = 1; $page <= 100; $page++) {
            $queues = self::cloudflare_request(
                $token,
                'GET',
                $base . '/queues?page=' . $page . '&per_page=500'
            );
            if (!is_array($queues)) {
                break;
            }
            foreach ($queues as $queue) {
                if (($queue['queue_name'] ?? '') === $queue_name) {
                    $queue_found = true;
                    break 2;
                }
            }
            if (count($queues) < 500) {
                break;
            }
        }

        $d1_found = false;
        foreach (is_array($d1) ? $d1 : [] as $database) {
            if (($database['name'] ?? '') === $d1_name && !empty($database['uuid'])) {
                $d1_found = true;
                break;
            }
        }

        $r2_found = false;
        $buckets = is_array($r2['buckets'] ?? null) ? $r2['buckets'] : [];
        foreach ($buckets as $bucket) {
            if (($bucket['name'] ?? '') === $r2_name) {
                $r2_found = true;
                break;
            }
        }

        return [
            'd1' => $d1_found,
            'r2' => $r2_found,
            'queue' => $queue_found,
            'all_present' => $d1_found && $r2_found && $queue_found,
        ];
    }

    private static function latest_setup_run(
        string $token,
        string $owner,
        string $repository,
        string $branch
    ): array {
        $path = '/repos/' . rawurlencode($owner) . '/' . rawurlencode($repository) .
            '/actions/workflows/' . rawurlencode(self::SETUP_WORKFLOW) .
            '/runs?branch=' . rawurlencode($branch) . '&event=workflow_dispatch&per_page=10';
        $payload = self::github_request($token, 'GET', $path);
        $runs = is_array($payload['workflow_runs'] ?? null) ? $payload['workflow_runs'] : [];
        $runs = array_values(array_filter($runs, static function ($run) use ($branch) {
            return is_array($run)
                && ($run['event'] ?? '') === 'workflow_dispatch'
                && ($run['head_branch'] ?? '') === $branch
                && ($run['path'] ?? '') === '.github/workflows/' . self::SETUP_WORKFLOW;
        }));
        usort($runs, static function (array $a, array $b): int {
            return strcmp((string) ($b['created_at'] ?? ''), (string) ($a['created_at'] ?? ''));
        });
        return $runs[0] ?? [];
    }

    private static function dispatch_or_resume_setup(
        string $github_token,
        string $owner,
        string $repository,
        string $branch,
        array $resource_state
    ): array {
        $run = self::latest_setup_run($github_token, $owner, $repository, $branch);
        $status = (string) ($run['status'] ?? '');
        $conclusion = (string) ($run['conclusion'] ?? '');

        if (in_array($status, ['queued', 'in_progress'], true)) {
            return [
                'action' => 'already-running',
                'run_id' => (int) ($run['id'] ?? 0),
                'run_url' => (string) ($run['html_url'] ?? ''),
            ];
        }

        $can_resume = !empty($run['id'])
            && $status === 'completed'
            && in_array($conclusion, ['failure', 'timed_out'], true)
            && !empty($resource_state['all_present']);

        if ($can_resume) {
            $tip = self::github_request(
                $github_token,
                'GET',
                '/repos/' . rawurlencode($owner) . '/' . rawurlencode($repository) .
                    '/commits/' . rawurlencode($branch)
            );
            if (!empty($tip['sha']) && !empty($run['head_sha']) &&
                hash_equals((string) $tip['sha'], (string) $run['head_sha'])) {
                self::github_request(
                    $github_token,
                    'POST',
                    '/repos/' . rawurlencode($owner) . '/' . rawurlencode($repository) .
                        '/actions/runs/' . (int) $run['id'] . '/rerun-failed-jobs'
                );
                return [
                    'action' => 'resumed-failed-stages',
                    'run_id' => (int) $run['id'],
                    'run_url' => (string) ($run['html_url'] ?? ''),
                ];
            }
        }

        self::github_request(
            $github_token,
            'POST',
            '/repos/' . rawurlencode($owner) . '/' . rawurlencode($repository) .
                '/actions/workflows/' . rawurlencode(self::SETUP_WORKFLOW) . '/dispatches',
            ['ref' => $branch]
        );
        return ['action' => 'dispatched-new-reconciliation', 'run_id' => 0, 'run_url' => ''];
    }

    private static function configure_cloudflare(array $input): array {
        $settings = self::settings();
        $account_id = strtolower(trim($input['cloudflare_account_id']));
        $cloudflare_token = trim($input['cloudflare_api_token']);
        $github_token = trim($input['github_token']);
        if ($cloudflare_token === '') {
            $cloudflare_token = self::decrypt_secret((string) ($settings['cloudflare_api_token_encrypted'] ?? ''));
        }
        if ($github_token === '') {
            $github_token = self::decrypt_secret((string) ($settings['github_token_encrypted'] ?? ''));
        }
        $repository = trim($input['github_repository']);

        if (!preg_match('/^[a-f0-9]{32}$/', $account_id)) {
            throw new RuntimeException('The Cloudflare Account ID must be 32 hexadecimal characters.');
        }
        if (strlen($cloudflare_token) < 20 || strlen($cloudflare_token) > 512) {
            throw new RuntimeException('Enter a Cloudflare API token. No usable encrypted token is saved yet, or the WordPress salts changed.');
        }
        if (strlen($github_token) < 20 || strlen($github_token) > 512) {
            throw new RuntimeException('Enter a GitHub fine-grained token. No usable encrypted token is saved yet, or the WordPress salts changed.');
        }

        $verify = self::remote('https://api.cloudflare.com/client/v4/user/tokens/verify', [
            'method' => 'GET',
            'headers' => ['Authorization' => 'Bearer ' . $cloudflare_token, 'Accept' => 'application/json'],
        ]);
        if (($verify['success'] ?? false) !== true || ($verify['result']['status'] ?? '') !== 'active') {
            throw new RuntimeException('The Cloudflare API token is not active.');
        }

        self::cloudflare_preflight($cloudflare_token, $account_id);

        [$owner, $repo] = self::github_repository_parts($repository);
        $repository_data = self::github_request($github_token, 'GET', '/repos/' . rawurlencode($owner) . '/' . rawurlencode($repo));
        $default_branch = isset($repository_data['default_branch']) ? (string) $repository_data['default_branch'] : '';
        if ($default_branch === '') {
            throw new RuntimeException('GitHub did not return the repository default branch.');
        }
        self::github_request(
            $github_token,
            'GET',
            '/repos/' . rawurlencode($owner) . '/' . rawurlencode($repo) . '/actions/workflows/' . rawurlencode(self::SETUP_WORKFLOW)
        );

        // Keep the credentials needed for unattended retries encrypted at rest.
        // They are never stored as plaintext in WordPress options or displayed again.
        $settings['cloudflare_api_token_encrypted'] = self::encrypt_secret($cloudflare_token);
        $settings['github_token_encrypted'] = self::encrypt_secret($github_token);
        self::save_settings($settings);

        $same_target = ($settings['cloudflare_account_id'] ?? '') === $account_id
            && ($settings['github_repository'] ?? '') === $repository
            && !empty($settings['worker_name']);

        if ($same_target) {
            $worker_name = (string) $settings['worker_name'];
            $worker_subdomain = (string) $settings['worker_subdomain'];
            $d1_name = (string) $settings['d1_name'];
            $r2_name = (string) $settings['r2_name'];
            $queue_name = (string) $settings['queue_name'];
            $hmac_secret = self::signing_secret($settings);
        } else {
            $slug = self::wordpress_slug();
            $suffix = self::random_suffix();
            $worker_name = 'helpcenter-' . substr($slug, 0, 20) . '-' . $suffix;
            $worker_subdomain = 'hc-' . substr($slug, 0, 20) . '-' . $suffix;
            $d1_name = 'hc_' . str_replace('-', '_', substr($slug, 0, 17)) . '_' . $suffix;
            $r2_name = 'hc-' . substr($slug, 0, 17) . '-' . $suffix . '-attachments';
            $queue_name = 'hc-' . substr($slug, 0, 17) . '-' . $suffix . '-jobs';
            $hmac_secret = bin2hex(random_bytes(32));
        }
        if (strlen($hmac_secret) < 32) {
            $hmac_secret = bin2hex(random_bytes(32));
        }

        $vapid_public = (string) ($settings['vapid_public_key'] ?? '');
        $vapid_private = self::decrypt_secret((string) ($settings['vapid_private_encrypted'] ?? ''));
        if (!preg_match('/^[A-Za-z0-9_-]{87}$/', $vapid_public) ||
            !preg_match('/^[A-Za-z0-9_-]{43}$/', $vapid_private)) {
            $vapid = self::generate_vapid_keypair();
            $vapid_public = $vapid['public'];
            $vapid_private = $vapid['private'];
        }

        // Reuse an existing workers.dev subdomain, otherwise the workflow creates
        // the generated one. This makes the public Worker URL predictable to WordPress.
        try {
            $subdomain = self::cloudflare_request(
                $cloudflare_token,
                'GET',
                '/accounts/' . rawurlencode($account_id) . '/workers/subdomain'
            );
            if (!empty($subdomain['subdomain'])) {
                $worker_subdomain = (string) $subdomain['subdomain'];
            }
        } catch (Throwable $error) {
            if (strpos($error->getMessage(), 'HTTP 404') === false) {
                throw new RuntimeException(
                    'Cloudflare could not read the workers.dev subdomain. Grant Workers Scripts: Write or Workers Admin at Account scope. Details: ' .
                    $error->getMessage()
                );
            }
            // A missing workers.dev subdomain is normal for a new account;
            // the setup workflow creates it before deploying the Worker.
        }

        $worker_url = 'https://' . $worker_name . '.' . $worker_subdomain . '.workers.dev';
        $issuer_host = strtolower((string) wp_parse_url(home_url('/'), PHP_URL_HOST));
        $issuer = 'wordpress:' . $issuer_host;
        $installer_user = wp_get_current_user();
        $web_push_subject = 'mailto:' . sanitize_email((string) $installer_user->user_email);

        $resource_state = self::cloudflare_named_resources(
            $cloudflare_token,
            $account_id,
            $d1_name,
            $r2_name,
            $queue_name
        );
        $previously_ready = $same_target && !empty($settings['ready_at']);
        if (!$same_target) {
            unset($settings['ready_at'], $settings['last_setup_run_id'], $settings['last_setup_run_url']);
        }

        // Persist generated identities and names before mutating GitHub. If any
        // GitHub API call or workflow dispatch fails, the next click reuses
        // exactly the same HMAC/VAPID keys and resource names.
        $settings['github_repository'] = $repository;
        $settings['github_default_branch'] = $default_branch;
        $settings['cloudflare_account_id'] = $account_id;
        $settings['worker_name'] = $worker_name;
        $settings['worker_subdomain'] = $worker_subdomain;
        $settings['worker_base_url'] = $worker_url;
        $settings['d1_name'] = $d1_name;
        $settings['r2_name'] = $r2_name;
        $settings['queue_name'] = $queue_name;
        $settings['hmac_secret_encrypted'] = self::encrypt_secret($hmac_secret);
        $settings['vapid_public_key'] = $vapid_public;
        $settings['vapid_private_encrypted'] = self::encrypt_secret($vapid_private);
        $settings['email_verified_meta_key'] = sanitize_key($input['email_verified_meta_key']);
        $settings['trust_existing_wordpress_emails'] = !empty($input['trust_existing_wordpress_emails']);
        $settings['setup_status'] = 'provisioning';
        $settings['setup_started_at'] = time();
        $settings['last_setup_error'] = '';
        $settings['missing_resources_at_retry'] = array_keys(array_filter([
            'd1' => empty($resource_state['d1']),
            'r2' => empty($resource_state['r2']),
            'queue' => empty($resource_state['queue']),
        ]));
        self::save_settings($settings);

        [$key_id, $public_key] = self::github_headers_for_secrets($github_token, $owner, $repo);
        self::set_github_secret($github_token, $owner, $repo, 'CLOUDFLARE_API_TOKEN', $cloudflare_token, $key_id, $public_key);
        self::set_github_secret($github_token, $owner, $repo, 'WP_ASSERTION_HMAC_SECRET', $hmac_secret, $key_id, $public_key);
        self::set_github_secret($github_token, $owner, $repo, 'WEB_PUSH_VAPID_PRIVATE_KEY', $vapid_private, $key_id, $public_key);
        self::set_github_secret($github_token, $owner, $repo, 'HC_INITIAL_ADMIN_WORDPRESS_ID', (string) get_current_user_id(), $key_id, $public_key);
        self::set_github_secret($github_token, $owner, $repo, 'HC_INITIAL_ADMIN_EMAIL', sanitize_email((string) $installer_user->user_email), $key_id, $public_key);
        self::set_github_secret($github_token, $owner, $repo, 'HC_INITIAL_ADMIN_NAME', sanitize_text_field((string) $installer_user->display_name), $key_id, $public_key);

        $variables = [
            'CLOUDFLARE_ACCOUNT_ID' => $account_id,
            'HC_WORKER_NAME' => $worker_name,
            'HC_WORKER_SUBDOMAIN' => $worker_subdomain,
            'HC_D1_NAME' => $d1_name,
            'HC_R2_BUCKET_NAME' => $r2_name,
            'HC_QUEUE_NAME' => $queue_name,
            'HC_WORDPRESS_URL' => untrailingslashit(home_url('/')),
            'HC_WEB_PUSH_VAPID_PUBLIC_KEY' => $vapid_public,
            'HC_WEB_PUSH_SUBJECT' => $web_push_subject,
            'HC_SETUP_PREVIOUSLY_READY' => $previously_ready ? 'true' : 'false',
        ];
        foreach ($variables as $name => $value) {
            self::set_github_variable($github_token, $owner, $repo, $name, $value);
        }

        $setup_action = self::dispatch_or_resume_setup(
            $github_token,
            $owner,
            $repo,
            $default_branch,
            $resource_state
        );
        if (($setup_action['action'] ?? '') === 'already-running') {
            $settings['setup_status'] = 'provisioning';
            $settings['last_setup_run_id'] = (int) ($setup_action['run_id'] ?? 0);
            $settings['last_setup_run_url'] = (string) ($setup_action['run_url'] ?? '');
            self::save_settings($settings);
            return $settings;
        }

        $settings['github_repository'] = $repository;
        $settings['github_default_branch'] = $default_branch;
        $settings['cloudflare_account_id'] = $account_id;
        $settings['worker_name'] = $worker_name;
        $settings['worker_subdomain'] = $worker_subdomain;
        $settings['worker_base_url'] = $worker_url;
        $settings['d1_name'] = $d1_name;
        $settings['r2_name'] = $r2_name;
        $settings['queue_name'] = $queue_name;
        $settings['hmac_secret_encrypted'] = self::encrypt_secret($hmac_secret);
        $settings['vapid_public_key'] = $vapid_public;
        $settings['vapid_private_encrypted'] = self::encrypt_secret($vapid_private);
        $settings['email_verified_meta_key'] = sanitize_key($input['email_verified_meta_key']);
        $settings['trust_existing_wordpress_emails'] = !empty($input['trust_existing_wordpress_emails']);
        $settings['setup_status'] = 'provisioning';
        $settings['setup_started_at'] = time();
        $settings['last_setup_error'] = '';
        if (!empty($setup_action['run_id'])) {
            $settings['last_setup_run_id'] = (int) $setup_action['run_id'];
            $settings['last_setup_run_url'] = (string) ($setup_action['run_url'] ?? '');
        } elseif (($setup_action['action'] ?? '') === 'dispatched-new-reconciliation') {
            unset($settings['last_setup_run_id'], $settings['last_setup_run_url']);
        }
        $settings['last_setup_action'] = (string) ($setup_action['action'] ?? 'dispatched-new-reconciliation');
        $settings['missing_resources_at_retry'] = array_keys(array_filter([
            'd1' => empty($resource_state['d1']),
            'r2' => empty($resource_state['r2']),
            'queue' => empty($resource_state['queue']),
        ]));
        self::save_settings($settings);
        self::ensure_portal_pages();
        return $settings;
    }

    public static function handle_configure(): void {
        if (!current_user_can('manage_options')) {
            wp_die(esc_html__('You do not have permission to configure HelpCenter.', 'hc-cloudflare-support'), 403);
        }
        check_admin_referer('hc_support_configure');
        $input = [
            'cloudflare_account_id' => isset($_POST['cloudflare_account_id']) ? sanitize_text_field(wp_unslash($_POST['cloudflare_account_id'])) : '',
            'cloudflare_api_token' => isset($_POST['cloudflare_api_token']) ? trim((string) wp_unslash($_POST['cloudflare_api_token'])) : '',
            'github_repository' => isset($_POST['github_repository']) ? sanitize_text_field(wp_unslash($_POST['github_repository'])) : '',
            'github_token' => isset($_POST['github_token']) ? trim((string) wp_unslash($_POST['github_token'])) : '',
            'email_verified_meta_key' => isset($_POST['email_verified_meta_key']) ? sanitize_key(wp_unslash($_POST['email_verified_meta_key'])) : '',
            'trust_existing_wordpress_emails' => !empty($_POST['trust_existing_wordpress_emails']),
        ];

        try {
            $settings = self::configure_cloudflare($input);
            self::redirect_admin('started');
        } catch (Throwable $error) {
            $settings = self::settings();
            $settings['last_setup_error'] = sanitize_text_field($error->getMessage());
            if (empty($settings['ready_at'])) {
                $settings['setup_status'] = 'error';
            }
            self::save_settings($settings);
            self::redirect_admin('error');
        }
    }

    public static function handle_verify(): void {
        if (!current_user_can('manage_options')) {
            wp_die(esc_html__('You do not have permission to verify HelpCenter.', 'hc-cloudflare-support'), 403);
        }
        check_admin_referer('hc_support_verify');
        $settings = self::settings();
        $worker_url = self::worker_base_url();
        if ($worker_url === '') {
            self::redirect_admin('not-configured');
        }

        $progress = self::workflow_progress($settings);
        if ($progress && $progress['status'] === 'completed' && $progress['conclusion'] !== 'success') {
            $failed_step = $progress['failed_step'] !== '' ? $progress['failed_step'] : 'a deployment step';
            $settings['setup_status'] = 'error';
            $settings['last_setup_run_id'] = $progress['id'];
            $settings['last_setup_run_url'] = $progress['html_url'];
            $settings['last_setup_error'] = 'GitHub Actions failed at "' . $failed_step .
                '". Correct the Cloudflare token/account permissions, then retry with the same repository and Account ID to reuse this installation\'s resource names.';
            self::save_settings($settings);
            self::redirect_admin('error');
        }
        if ($progress && in_array($progress['status'], ['queued', 'in_progress'], true)) {
            $settings['setup_status'] = 'provisioning';
            $settings['last_setup_run_id'] = $progress['id'];
            $settings['last_setup_run_url'] = $progress['html_url'];
            $settings['last_setup_error'] = '';
            self::save_settings($settings);
            self::redirect_admin('pending');
        }
        if ($progress && $progress['status'] === 'completed' && $progress['conclusion'] === 'success') {
            $settings['last_setup_run_id'] = $progress['id'];
            $settings['last_setup_run_url'] = $progress['html_url'];
            self::save_settings($settings);
        }

        $response = wp_remote_get($worker_url . '/health', [
            'timeout' => 15,
            'redirection' => 0,
            'reject_unsafe_urls' => true,
            'headers' => ['Accept' => 'application/json', 'Cache-Control' => 'no-cache'],
        ]);
        if (is_wp_error($response)) {
            $settings['setup_status'] = 'provisioning';
            $settings['last_setup_error'] = 'The Worker has not responded yet. The GitHub setup workflow may still be running.';
            self::save_settings($settings);
            self::redirect_admin('pending');
        }
        $code = (int) wp_remote_retrieve_response_code($response);
        $body = json_decode((string) wp_remote_retrieve_body($response), true);
        $checks = is_array($body['checks'] ?? null) ? $body['checks'] : [];
        $ready = $code === 200
            && ($body['status'] ?? '') === 'infrastructure_ready'
            && ($checks['d1'] ?? '') === 'ok'
            && ($checks['schema']['status'] ?? '') === 'ok'
            && ($checks['r2'] ?? '') === 'ok'
            && ($checks['queues'] ?? '') === 'configured'
            && ($checks['authentication'] ?? '') === 'configured'
            && ($checks['ai'] ?? '') === 'configured'
            && ($checks['web_push'] ?? '') === 'configured';

        if ($ready) {
            $settings['setup_status'] = 'ready';
            $settings['ready_at'] = time();
            $settings['last_setup_error'] = '';
            unset($settings['missing_resources_at_retry']);
        } else {
            $settings['setup_status'] = 'provisioning';
            $settings['last_setup_error'] = 'The Worker is reachable but has not passed all readiness checks yet.';
        }
        self::save_settings($settings);
        self::redirect_admin($ready ? 'ready' : 'pending');
    }

    private static function redirect_admin(string $status): void {
        wp_safe_redirect(add_query_arg(
            ['page' => self::PAGE, 'hc_setup' => $status],
            admin_url('admin.php')
        ));
        exit;
    }

    public static function render_admin_page(): void {
        if (!current_user_can('manage_options')) {
            return;
        }
        $settings = self::settings();
        $manifest = self::manifest();
        $repo_default = (string) ($settings['github_repository'] ?? $manifest['repository'] ?? '');
        $worker_url = self::worker_base_url();
        $progress = self::workflow_progress($settings);
        if ($progress) {
            $settings['last_setup_run_id'] = $progress['id'];
            $settings['last_setup_run_url'] = $progress['html_url'];
            if ($progress['status'] === 'completed' && $progress['conclusion'] !== 'success') {
                $failed_step = $progress['failed_step'] !== '' ? $progress['failed_step'] : 'a deployment step';
                $settings['setup_status'] = 'error';
                $settings['last_setup_error'] = 'GitHub Actions failed at "' . $failed_step .
                    '". Correct the Cloudflare token/account permissions, then retry with the same repository and Account ID to reuse this installation\'s resource names.';
            } elseif (in_array($progress['status'], ['queued', 'in_progress'], true)) {
                $settings['setup_status'] = 'provisioning';
            }
            self::save_settings($settings);
        }
        $status = (string) ($_GET['hc_setup'] ?? '');
        if ($progress && $progress['status'] === 'completed' && $progress['conclusion'] !== 'success') {
            $status = 'error';
        }
        $error = (string) ($settings['last_setup_error'] ?? '');
        $workflow_url = '';
        if (!empty($settings['github_repository'])) {
            $workflow_url = 'https://github.com/' . rawurlencode((string) $settings['github_repository']) . '/actions/workflows/' . self::SETUP_WORKFLOW;
        }

        echo '<div class="wrap hc-cloudflare-setup">';
        echo '<h1>HelpCenter Cloudflare setup</h1>';
        echo '<p>Connect your own GitHub fork and Cloudflare account. The installer provisions an isolated Worker, D1 database, R2 bucket and Queue, applies the new schema and connects this WordPress site.</p>';

        if ($status === 'started') {
            echo '<div class="notice notice-info"><p>Setup workflow dispatched. Cloudflare resources and the Worker are being created. Use Verify connection below to check progress.</p></div>';
        } elseif ($status === 'ready') {
            echo '<div class="notice notice-success"><p>HelpCenter is deployed and passed the Worker readiness checks.</p></div>';
        } elseif ($status === 'pending') {
            echo '<div class="notice notice-info"><p>The Worker is not ready yet. Check the GitHub Actions workflow and try Verify connection again.</p></div>';
        } elseif ($status === 'error' && $error !== '') {
            echo '<div class="notice notice-error"><p>' . esc_html($error) . '</p></div>';
        }

        if ($error !== '' && $status !== 'error') {
            echo '<div class="notice notice-warning"><p>' . esc_html($error) . '</p></div>';
        }
        if (!empty($settings['missing_resources_at_retry']) && is_array($settings['missing_resources_at_retry'])) {
            $missing = array_map('sanitize_key', $settings['missing_resources_at_retry']);
            echo '<div class="notice notice-warning"><p><strong>Resource recovery detected:</strong> ' .
                esc_html(implode(', ', $missing)) .
                ' was missing in Cloudflare. The setup workflow will create only the missing resources and reconnect them. Existing resources will be reused.</p></div>';
        }

        if ($worker_url !== '') {
            echo '<div class="card" style="max-width:780px;padding:18px;margin:16px 0">';
            echo '<h2 style="margin-top:0">Your HelpCenter Worker</h2>';
            if (($settings['setup_status'] ?? '') === 'ready') {
                echo '<p><a href="' . esc_url($worker_url) . '" target="_blank" rel="noopener noreferrer">' . esc_html($worker_url) . '</a></p>';
            } else {
                echo '<p><code>' . esc_html($worker_url) . '</code></p>';
                echo '<p class="description">Reserved Worker address. It is not live until the GitHub deployment workflow completes successfully.</p>';
            }
            echo '<p>Status: <strong>' . esc_html(ucfirst((string) ($settings['setup_status'] ?? 'provisioning'))) . '</strong></p>';
            if (!empty($progress['html_url'])) {
                echo '<p><a href="' . esc_url($progress['html_url']) . '" target="_blank" rel="noopener noreferrer">Open the latest deployment run';
                if (!empty($progress['run_number'])) {
                    echo ' (#' . esc_html((string) $progress['run_number']) . ')';
                }
                echo '</a></p>';
                if ($progress['status'] === 'in_progress' && $progress['current_step'] !== '') {
                    echo '<p>Current step: <strong>' . esc_html($progress['current_step']) . '</strong></p>';
                } elseif ($progress['status'] === 'completed' && $progress['conclusion'] !== 'success') {
                    echo '<p>Failed step: <strong>' . esc_html($progress['failed_step'] ?: 'See the workflow logs') . '</strong></p>';
                } elseif ($progress['status'] === 'completed' && $progress['conclusion'] === 'success') {
                    echo '<p>The workflow completed. Use Verify connection to confirm the Worker health checks.</p>';
                }
            }
            if ($workflow_url !== '') {
                echo '<p><a href="' . esc_url($workflow_url) . '" target="_blank" rel="noopener noreferrer">View deployment workflow history</a></p>';
            }
            echo '<form id="hc-auto-verify-form" method="post" action="' . esc_url(admin_url('admin-post.php')) . '">';
            echo '<input type="hidden" name="action" value="hc_support_verify">';
            wp_nonce_field('hc_support_verify');
            submit_button(__('Verify connection', 'hc-cloudflare-support'), 'secondary', 'submit', false);
            echo '</form></div>';
        }

        $portal_links = self::ensure_portal_pages();
        echo '<h2>Your WordPress portal pages</h2>';
        echo '<p>The installer creates these pages automatically. Add them to your site navigation only if you want them visible in your theme menu.</p>';
        echo '<ul>';
        foreach (['customer' => 'Customer Help Center', 'agent' => 'Agent workspace', 'admin' => 'Support administration'] as $key => $label) {
            if (!empty($portal_links[$key])) {
                echo '<li><a href="' . esc_url($portal_links[$key]) . '" target="_blank" rel="noopener noreferrer">' . esc_html($label) . '</a></li>';
            }
        }
        echo '</ul>';

        $has_existing_target = !empty($settings['worker_name']) && !empty($settings['github_repository']);
        echo '<h2>' . ($has_existing_target ? 'Retry or update this HelpCenter deployment' : 'Configure HelpCenter') . '</h2>';
        echo '<p>GitHub and Cloudflare tokens are saved encrypted at rest in WordPress using AES-256-GCM and your WordPress salts. They are never stored as plaintext or displayed again. Leave the token fields blank on retries; re-enter a token only when you rotate or replace it. ';
        if ($has_existing_target) {
            echo 'Keeping the same GitHub repository and Cloudflare Account ID reuses this installation\'s resource names. When the latest run failed and D1, R2 and Queue are intact, HelpCenter resumes only the failed and downstream GitHub Actions jobs. If one of those resources is missing, it starts a reconciliation run that recreates only missing resources and repairs the deployment. Changing the repository or Account ID creates a separate resource set.';
        } else {
            echo 'The installer creates the Worker configuration, first administrator, AI binding, signing key and browser-notification keys automatically.';
        }
        echo '</p>';
        $saved_cloudflare_token = strlen(self::decrypt_secret((string) ($settings['cloudflare_api_token_encrypted'] ?? ''))) >= 20;
        $saved_github_token = strlen(self::decrypt_secret((string) ($settings['github_token_encrypted'] ?? ''))) >= 20;
        echo '<form method="post" action="' . esc_url(admin_url('admin-post.php')) . '" autocomplete="off">';
        echo '<input type="hidden" name="action" value="hc_support_configure">';
        wp_nonce_field('hc_support_configure');
        echo '<table class="form-table" role="presentation"><tbody>';
        echo '<tr><th scope="row"><label for="hc_github_repository">GitHub repository</label></th><td>';
        echo '<input id="hc_github_repository" name="github_repository" type="text" class="regular-text" placeholder="your-account/your-fork" value="' . esc_attr($repo_default) . '" required>';
        echo '<p class="description">Use the fork that contains the HelpCenter self-hosted setup workflow on its default branch.</p></td></tr>';
        echo '<tr><th scope="row"><label for="hc_github_token">GitHub fine-grained token</label></th><td>';
        echo '<input id="hc_github_token" name="github_token" type="password" class="regular-text" placeholder="' . esc_attr($saved_github_token ? 'Saved encrypted — leave blank to reuse' : 'github_pat_...') . '" autocomplete="new-password"' . ($saved_github_token ? '' : ' required') . '>';
        echo '<p class="description">Repository permissions: Actions read/write, Secrets read/write, Variables read/write, Contents read. Limit access to this repository.</p></td></tr>';
        echo '<tr><th scope="row"><label for="hc_cloudflare_account_id">Cloudflare Account ID</label></th><td>';
        echo '<input id="hc_cloudflare_account_id" name="cloudflare_account_id" type="text" class="regular-text" placeholder="32-character account ID" value="' . esc_attr((string) ($settings['cloudflare_account_id'] ?? '')) . '" required>';
        echo '</td></tr>';
        echo '<tr><th scope="row"><label for="hc_cloudflare_api_token">Cloudflare API token</label></th><td>';
        echo '<input id="hc_cloudflare_api_token" name="cloudflare_api_token" type="password" class="regular-text" placeholder="' . esc_attr($saved_cloudflare_token ? 'Saved encrypted — leave blank to reuse' : 'Cloudflare API token') . '" autocomplete="new-password"' . ($saved_cloudflare_token ? '' : ' required') . '>';
        echo '<p class="description">Use Account scope for the exact Account ID above. Required permissions: D1: Write; Workers R2 Storage: Write; Queues: Write; Workers Scripts: Write (or Workers Admin); Workers AI: Read. The installer tests access before dispatching. Do not use your Global API Key.</p></td></tr>';
        echo '<tr><th scope="row"><label for="hc_email_verified_meta_key">Verified-email user meta key (optional)</label></th><td>';
        echo '<input id="hc_email_verified_meta_key" name="email_verified_meta_key" type="text" class="regular-text" placeholder="e.g. email_verified" value="' . esc_attr((string) ($settings['email_verified_meta_key'] ?? '')) . '">';
        echo '<p class="description">Use the user-meta key your email-verification plugin sets to 1/true/yes/verified. This is used for first-time customer creation and staff invitation activation.</p>';
        echo '<label><input type="checkbox" name="trust_existing_wordpress_emails" value="1" ' . checked(!empty($settings['trust_existing_wordpress_emails']), true, false) . '> Trust the email address on every logged-in WordPress account as verified.</label>';
        echo '<p class="description">Only enable this when your store registration process already verifies email ownership. Otherwise leave it off and set the verified-email meta key.</p></td></tr>';
        echo '</tbody></table>';
        submit_button($has_existing_target ? __('Retry deployment using the existing resource names', 'hc-cloudflare-support') : __('Configure my Cloudflare Worker automatically', 'hc-cloudflare-support'), 'primary', 'submit', true);
        echo '</form>';

        if (in_array($status, ['started', 'pending'], true)) {
            echo '<p class="description">Setup is checked automatically every 15 seconds. Keep this page open while your Worker is being created.</p>';
            echo '<script>(function(){try{var key="hc-cloudflare-setup-polls";var count=parseInt(sessionStorage.getItem(key)||"0",10);if(count<30){sessionStorage.setItem(key,String(count+1));window.setTimeout(function(){var form=document.getElementById("hc-auto-verify-form");if(form)form.submit();},15000);}else{var note=document.createElement("p");note.className="description";note.textContent="Automatic checks paused after 30 attempts. Review the GitHub Actions workflow, then use Verify connection to check again.";var form=document.getElementById("hc-auto-verify-form");if(form)form.parentNode.insertBefore(note,form);}}catch(e){}})();</script>';
        } elseif (in_array($status, ['ready', 'error', 'not-configured'], true)) {
            echo '<script>try{sessionStorage.removeItem("hc-cloudflare-setup-polls");}catch(e){}</script>';
        }

        echo '<hr><h2>Optional custom-template shortcodes</h2>';
        echo '<p>After setup, place these shortcodes on private WordPress pages or menus:</p>';
        echo '<p><code>[hc_support_portal target="customer" label="Help Center"]</code></p>';
        echo '<p><code>[hc_support_portal target="agent" label="Agent workspace"]</code></p>';
        echo '<p><code>[hc_support_portal target="admin" label="Support administration"]</code></p>';
        echo '<p>Staff invitation activation can use <code>[hc_support_portal target="activate" invite="ONE_TIME_TOKEN" label="Activate staff account"]</code>.</p>';
        echo '<p>Workers AI and browser push notifications are enabled automatically. Workers AI usage is billed by Cloudflare. Ably realtime can be added later; durable API polling is used by default. Attachment malware scanning still requires a separately configured scanner service.</p>';
        echo '<p>Cloudflare resources created by this installer are owned by your account. Re-running setup reuses the generated resource names and does not delete databases, buckets, queues or Worker scripts.</p>';
        echo '</div>';
    }
}

HC_Cloudflare_Support_Bridge::boot();

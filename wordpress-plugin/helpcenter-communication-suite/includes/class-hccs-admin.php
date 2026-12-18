<?php
if (!defined('ABSPATH')) {
    exit;
}

final class HCCS_Admin {
    public static function init(): void {
        add_action('admin_menu', array(__CLASS__, 'register_menu'));
        add_action('admin_init', array(__CLASS__, 'register_settings'));
        add_action('admin_post_hccs_add_inbox', array(__CLASS__, 'add_inbox'));
    }

    public static function register_menu(): void {
        add_menu_page(
            __('Communication Suite', 'helpcenter-communication-suite'),
            __('Communication Suite', 'helpcenter-communication-suite'),
            'hccs_manage_email',
            'hccs-dashboard',
            array(__CLASS__, 'render_dashboard'),
            'dashicons-email-alt2',
            57
        );
        add_submenu_page('hccs-dashboard', __('Overview', 'helpcenter-communication-suite'), __('Overview', 'helpcenter-communication-suite'), 'hccs_manage_email', 'hccs-dashboard', array(__CLASS__, 'render_dashboard'));
        add_submenu_page('hccs-dashboard', __('Email Accounts', 'helpcenter-communication-suite'), __('Email Accounts', 'helpcenter-communication-suite'), 'hccs_manage_email', 'hccs-inboxes', array(__CLASS__, 'render_inboxes'));
        add_submenu_page('hccs-dashboard', __('Teams & Routing', 'helpcenter-communication-suite'), __('Teams & Routing', 'helpcenter-communication-suite'), 'hccs_manage_teams', 'hccs-routing', array(__CLASS__, 'render_routing'));
        add_submenu_page('hccs-dashboard', __('Integration', 'helpcenter-communication-suite'), __('Integration', 'helpcenter-communication-suite'), 'manage_options', 'hccs-integration', array(__CLASS__, 'render_integration'));
    }

    public static function register_settings(): void {
        register_setting('hccs_settings_group', 'hccs_settings', array(
            'type' => 'array',
            'sanitize_callback' => array(__CLASS__, 'sanitize_settings'),
            'default' => array(),
        ));
    }

    public static function sanitize_settings($input): array {
        $input = is_array($input) ? $input : array();
        return array(
            'api_base_url' => esc_url_raw($input['api_base_url'] ?? ''),
            'inbound_mode' => 'cloudflare_worker',
            'outbound_mode' => 'smtp2go',
            // Provisioning is deliberately not enabled by a settings save.
            'provisioning_enabled' => '0',
        );
    }

    private static function page_header(string $title, string $description): void {
        echo '<div class="wrap"><h1>' . esc_html($title) . '</h1><p>' . esc_html($description) . '</p>';
    }

    public static function render_dashboard(): void {
        if (!current_user_can('hccs_manage_email')) {
            wp_die(esc_html__('You do not have permission to access this page.', 'helpcenter-communication-suite'));
        }
        global $wpdb;
        $p = $wpdb->prefix . 'hccs_';
        $counts = array(
            'inboxes' => (int) $wpdb->get_var("SELECT COUNT(*) FROM {$p}inboxes"),
            'teams' => (int) $wpdb->get_var("SELECT COUNT(*) FROM {$p}teams"),
            'threads' => (int) $wpdb->get_var("SELECT COUNT(*) FROM {$p}threads"),
        );
        self::page_header(__('Communication Suite', 'helpcenter-communication-suite'), __('Independent email operations and internal communications. Existing HelpCenter tickets and live chat remain separate.', 'helpcenter-communication-suite'));
        echo '<div class="notice notice-info"><p>' . esc_html__('Foundation installed. Configure the integration and email inboxes before enabling inbound processing.', 'helpcenter-communication-suite') . '</p></div>';
        echo '<div style="display:flex;gap:16px;flex-wrap:wrap">';
        foreach (array('inboxes' => __('Email inboxes', 'helpcenter-communication-suite'), 'teams' => __('Teams', 'helpcenter-communication-suite'), 'threads' => __('Email threads', 'helpcenter-communication-suite')) as $key => $label) {
            echo '<div class="card" style="min-width:180px;padding:16px"><h2 style="margin-top:0">' . esc_html($label) . '</h2><strong style="font-size:28px">' . esc_html((string) $counts[$key]) . '</strong></div>';
        }
        echo '</div></div>';
    }

    public static function add_inbox(): void {
        if (!current_user_can('hccs_manage_email')) {
            wp_die(esc_html__('You do not have permission to manage email accounts.', 'helpcenter-communication-suite'));
        }
        check_admin_referer('hccs_add_inbox');
        $email = sanitize_email(wp_unslash($_POST['email_address'] ?? ''));
        $display = sanitize_text_field(wp_unslash($_POST['display_name'] ?? ''));
        $receiving = isset($_POST['receiving_enabled']) ? 1 : 0;
        $sending = isset($_POST['sending_enabled']) ? 1 : 0;
        if (!$email || !is_email($email)) {
            wp_safe_redirect(add_query_arg(array('page' => 'hccs-inboxes', 'hccs_notice' => 'invalid_email'), admin_url('admin.php')));
            exit;
        }
        $local = strtolower((string) strtok($email, '@'));
        if (str_starts_with($local, 'noreply') || str_starts_with($local, 'no-reply')) {
            $receiving = 0;
        }
        global $wpdb;
        $table = $wpdb->prefix . 'hccs_inboxes';
        $existing = $wpdb->get_var($wpdb->prepare("SELECT inbox_id FROM {$table} WHERE email_address = %s", strtolower($email)));
        if ($existing) {
            wp_safe_redirect(add_query_arg(array('page' => 'hccs-inboxes', 'hccs_notice' => 'duplicate'), admin_url('admin.php')));
            exit;
        }
        $now = current_time('mysql', true);
        $ok = $wpdb->insert($table, array(
            'email_address' => strtolower($email),
            'display_name' => $display,
            'receiving_enabled' => $receiving,
            'sending_enabled' => $sending,
            'reply_policy' => $receiving ? 'allowed' : 'blocked',
            'routing_mode' => 'team',
            'status' => 'active',
            'created_at' => $now,
            'updated_at' => $now,
        ), array('%s','%s','%d','%d','%s','%s','%s','%s','%s'));
        $notice = $ok ? 'created' : 'save_failed';
        wp_safe_redirect(add_query_arg(array('page' => 'hccs-inboxes', 'hccs_notice' => $notice), admin_url('admin.php')));
        exit;
    }

    public static function render_inboxes(): void {
        if (!current_user_can('hccs_manage_email')) {
            wp_die(esc_html__('You do not have permission to access this page.', 'helpcenter-communication-suite'));
        }
        global $wpdb;
        $table = $wpdb->prefix . 'hccs_inboxes';
        $rows = $wpdb->get_results("SELECT * FROM {$table} ORDER BY inbox_id DESC LIMIT 200", ARRAY_A);
        self::page_header(__('Email Accounts', 'helpcenter-communication-suite'), __('Configure company sender and receiving identities. No-reply addresses are automatically restricted to sending only.', 'helpcenter-communication-suite'));
        $notice = sanitize_key(wp_unslash($_GET['hccs_notice'] ?? ''));
        $messages = array(
            'created' => __('Email address added.', 'helpcenter-communication-suite'),
            'duplicate' => __('That email address is already configured.', 'helpcenter-communication-suite'),
            'invalid_email' => __('Enter a valid email address.', 'helpcenter-communication-suite'),
            'save_failed' => __('The email address could not be saved.', 'helpcenter-communication-suite'),
        );
        if (isset($messages[$notice])) {
            echo '<div class="notice notice-' . ($notice === 'created' ? 'success' : 'error') . '"><p>' . esc_html($messages[$notice]) . '</p></div>';
        }
        echo '<h2>' . esc_html__('Add company email address', 'helpcenter-communication-suite') . '</h2>';
        echo '<form method="post" action="' . esc_url(admin_url('admin-post.php')) . '">';
        echo '<input type="hidden" name="action" value="hccs_add_inbox">';
        wp_nonce_field('hccs_add_inbox');
        echo '<table class="form-table"><tr><th><label for="hccs-email-address">' . esc_html__('Email address', 'helpcenter-communication-suite') . '</label></th><td><input required type="email" class="regular-text" id="hccs-email-address" name="email_address" placeholder="contact@example.com"></td></tr>';
        echo '<tr><th><label for="hccs-display-name">' . esc_html__('Display name', 'helpcenter-communication-suite') . '</label></th><td><input type="text" class="regular-text" id="hccs-display-name" name="display_name" maxlength="120"></td></tr>';
        echo '<tr><th>' . esc_html__('Capabilities', 'helpcenter-communication-suite') . '</th><td><label><input type="checkbox" name="receiving_enabled" value="1" checked> ' . esc_html__('Receive incoming emails', 'helpcenter-communication-suite') . '</label><br><label><input type="checkbox" name="sending_enabled" value="1" checked> ' . esc_html__('Send customer replies', 'helpcenter-communication-suite') . '</label><p class="description">' . esc_html__('Addresses beginning with noreply or no-reply are forced to sending-only.', 'helpcenter-communication-suite') . '</p></td></tr></table>';
        submit_button(__('Add email address', 'helpcenter-communication-suite'));
        echo '</form><hr><h2>' . esc_html__('Configured addresses', 'helpcenter-communication-suite') . '</h2>';
        echo '<table class="widefat striped"><thead><tr><th>' . esc_html__('Address', 'helpcenter-communication-suite') . '</th><th>' . esc_html__('Receiving', 'helpcenter-communication-suite') . '</th><th>' . esc_html__('Sending', 'helpcenter-communication-suite') . '</th><th>' . esc_html__('Reply policy', 'helpcenter-communication-suite') . '</th></tr></thead><tbody>';
        if (!$rows) {
            echo '<tr><td colspan="4">' . esc_html__('No email addresses configured yet.', 'helpcenter-communication-suite') . '</td></tr>';
        } else {
            foreach ($rows as $row) {
                echo '<tr><td><strong>' . esc_html($row['email_address']) . '</strong><br><small>' . esc_html($row['display_name']) . '</small></td><td>' . esc_html($row['receiving_enabled'] ? __('Enabled', 'helpcenter-communication-suite') : __('Disabled', 'helpcenter-communication-suite')) . '</td><td>' . esc_html($row['sending_enabled'] ? __('Enabled', 'helpcenter-communication-suite') : __('Disabled', 'helpcenter-communication-suite')) . '</td><td>' . esc_html($row['reply_policy']) . '</td></tr>';
            }
        }
        echo '</tbody></table><p class="description">' . esc_html__('This configuration does not modify DNS, MX records or provider settings. Inbound routing is enabled only after the Cloudflare integration is provisioned and verified.', 'helpcenter-communication-suite') . '</p></div>';
    }

    public static function render_routing(): void {
        if (!current_user_can('hccs_manage_teams')) {
            wp_die(esc_html__('You do not have permission to access this page.', 'helpcenter-communication-suite'));
        }
        self::page_header(__('Teams & Routing', 'helpcenter-communication-suite'), __('Configure team-specific routes or shared agent pools with automatic round-robin assignment.', 'helpcenter-communication-suite'));
        echo '<div class="notice notice-info"><p>' . esc_html__('Team management, agent eligibility and automatic assignment controls are being implemented in the next slice.', 'helpcenter-communication-suite') . '</p></div></div>';
    }

    public static function render_integration(): void {
        if (!current_user_can('manage_options')) {
            wp_die(esc_html__('You do not have permission to access this page.', 'helpcenter-communication-suite'));
        }
        $settings = get_option('hccs_settings', array());
        self::page_header(__('Cloudflare & Email Integration', 'helpcenter-communication-suite'), __('Connect the isolated email service to Cloudflare Workers, D1, R2, Queues and SMTP2GO.', 'helpcenter-communication-suite'));
        echo '<form method="post" action="options.php">';
        settings_fields('hccs_settings_group');
        echo '<table class="form-table"><tr><th><label for="hccs-api-base-url">' . esc_html__('Communication API URL', 'helpcenter-communication-suite') . '</label></th><td><input class="regular-text" type="url" id="hccs-api-base-url" name="hccs_settings[api_base_url]" value="' . esc_attr($settings['api_base_url'] ?? '') . '" placeholder="https://communication-api.example.workers.dev"><p class="description">' . esc_html__('The dedicated Communication Suite Worker endpoint. Do not point this at the existing HelpCenter ticket API.', 'helpcenter-communication-suite') . '</p></td></tr></table>';
        submit_button(__('Save integration endpoint', 'helpcenter-communication-suite'));
        echo '</form></div>';
    }
}

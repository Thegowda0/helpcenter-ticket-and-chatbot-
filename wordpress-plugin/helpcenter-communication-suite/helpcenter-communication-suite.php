<?php
/**
 * Plugin Name: HelpCenter Communication Suite
 * Description: Isolated email operations, team routing and internal communications for HelpCenter.
 * Version: 0.1.0
 * Requires at least: 6.2
 * Requires PHP: 8.1
 * Author: HelpCenter
 * Text Domain: helpcenter-communication-suite
 */

if (!defined('ABSPATH')) {
    exit;
}

define('HCCS_VERSION', '0.1.0');
define('HCCS_FILE', __FILE__);
define('HCCS_DIR', plugin_dir_path(__FILE__));
define('HCCS_URL', plugin_dir_url(__FILE__));

require_once HCCS_DIR . 'includes/class-hccs-install.php';
require_once HCCS_DIR . 'includes/class-hccs-admin.php';
require_once HCCS_DIR . 'includes/class-hccs-rest.php';

register_activation_hook(__FILE__, array('HCCS_Install', 'activate'));

add_action('plugins_loaded', static function (): void {
    HCCS_Install::maybe_upgrade();
    HCCS_Admin::init();
    HCCS_REST::init();
});

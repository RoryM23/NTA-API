// Simple test script for download manager
const { downloadZip } = require('./downloadManager');
const { loadGTFSUpdateConfig } = require('./configLoader');

async function testDownload() {
    console.log('Testing download manager...\n');
    
    // Load configuration
    const config = loadGTFSUpdateConfig();
    
    console.log('Configuration loaded:');
    console.log(`  URL: ${config.url}`);
    console.log(`  Retry attempts: ${config.retry_attempts}`);
    console.log(`  Retry delay: ${config.retry_delay_seconds}s`);
    console.log(`  Temp directory: ${config.temp_directory}\n`);
    
    // Test download
    const result = await downloadZip(config.url, config);
    
    if (result.success) {
        console.log('\n✓ Download test PASSED');
        console.log(`  File saved to: ${result.filePath}`);
    } else {
        console.log('\n✗ Download test FAILED');
        console.log(`  Error: ${result.error.message}`);
    }
}

// Run test
testDownload().catch(error => {
    console.error('Test failed with error:', error);
    process.exit(1);
});

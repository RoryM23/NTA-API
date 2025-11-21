/**
 * Test script for GTFS update scheduler
 * This script tests the scheduler initialization and manual trigger
 */

const { startUpdateScheduler, stopUpdateScheduler, triggerUpdate } = require('./gtfsUpdater');
const { loadGTFSUpdateConfig } = require('./configLoader');

async function testScheduler() {
    console.log('=== Testing GTFS Update Scheduler ===\n');
    
    // Load configuration
    console.log('1. Loading configuration...');
    const config = loadGTFSUpdateConfig();
    console.log('   Configuration loaded successfully\n');
    
    // Start scheduler
    console.log('2. Starting scheduler...');
    startUpdateScheduler(config);
    console.log('   Scheduler started\n');
    
    // Wait a moment
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    // Test manual trigger (commented out to avoid actual download)
    // Uncomment the following lines to test manual trigger:
    /*
    console.log('3. Testing manual trigger...');
    try {
        const result = await triggerUpdate();
        console.log('   Manual trigger completed:', result.status);
    } catch (error) {
        console.log('   Manual trigger error:', error.message);
    }
    */
    
    console.log('3. Skipping manual trigger test (uncomment in code to test)\n');
    
    // Stop scheduler
    console.log('4. Stopping scheduler...');
    stopUpdateScheduler();
    console.log('   Scheduler stopped\n');
    
    console.log('=== Test Complete ===');
    console.log('Note: To test actual updates, uncomment the manual trigger section');
}

// Run test
testScheduler().catch(error => {
    console.error('Test failed:', error);
    process.exit(1);
});

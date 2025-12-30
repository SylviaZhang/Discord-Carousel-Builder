require('dotenv').config();
const { Client, GatewayIntentBits, EmbedBuilder, ApplicationCommandOptionType } = require('discord.js');
const puppeteer = require('puppeteer');

// Create a new client instance
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
    ]
});

client.once('clientReady', async (c) => {
    console.log(`Logged in as ${c.user.tag}!`);
    console.log(`Bot started! Found ${client.guilds.cache.size} servers.`);

    // 0. GLOBAL CLEANUP (The hidden ghost)
    try {
        console.log("Checking for global commands...");
        const globalCommands = await client.application.commands.fetch();
        const oldGlobal = globalCommands.find(cmd => cmd.name === 'carousel');
        if (oldGlobal) {
            console.log(`[GLOBAL CLEANUP] Found global 'carousel' command. Deleting...`);
            await client.application.commands.delete(oldGlobal.id);
            console.log(`[GLOBAL CLEANUP] Deleted.`);
        } else {
            console.log(`[GLOBAL CLEANUP] No global 'carousel' command found.`);
        }
    } catch (e) {
        console.error(`[GLOBAL CLEANUP ERROR]`, e.message);
    }

    // PDF Command Data
    const data = {
        name: 'pdf',
        description: 'Convert a PDF into a swipeable image gallery',
        options: [
            {
                name: 'file',
                type: ApplicationCommandOptionType.Attachment,
                description: 'Upload your PDF file (Optional)',
                required: false,
            },
            {
                name: 'url',
                type: ApplicationCommandOptionType.String,
                description: 'Direct link to a PDF file (Optional)',
                required: false,
            }
        ],
    };

    // Register command to all servers
    client.guilds.cache.forEach(async guild => {
        // 1. EXPLICIT SERVER CLEANUP
        try {
            const commands = await guild.commands.fetch();
            const oldCommand = commands.find(cmd => cmd.name === 'carousel');
            if (oldCommand) {
                console.log(`[SERVER CLEANUP] Found old 'carousel' command in ${guild.name}. Deleting...`);
                await guild.commands.delete(oldCommand.id);
                console.log(`[SERVER CLEANUP] Deleted 'carousel'.`);
            }
        } catch (e) {
            console.error(`[SERVER CLEANUP ERROR] Could not cleanup in ${guild.name}:`, e.message);
        }

        // 2. Register New 'pdf' Command
        guild.commands.set([data])
            .then(() => console.log(`SUCCESS: Registered 'pdf' command in server: ${guild.name}`))
            .catch(err => console.error(`FAILED to register in ${guild.name}:`, err));
    });
});

client.on('interactionCreate', async interaction => {
    if (!interaction.isChatInputCommand()) return;

    // Only handle 'pdf' command
    if (interaction.commandName !== 'pdf') return;

    const attachment = interaction.options.getAttachment('file');
    const urlOption = interaction.options.getString('url');

    // 0. Safety Check: Must have at least one input
    if (!attachment && !urlOption) {
        return interaction.reply({
            content: "❌ **Error**: Please provide either a **file** OR a **URL**.",
            ephemeral: true
        });
    }

    // Determine Source
    let pdfUrl = '';
    let pdfName = 'document.pdf';

    if (attachment) {
        // 1a. Validate Attachment
        if (attachment.contentType !== 'application/pdf') {
            return interaction.reply({ content: "❌ The uploaded file is not a PDF.", ephemeral: true });
        }
        pdfUrl = attachment.url;
        pdfName = attachment.name;
    } else {
        // 1b. Validate URL (Basic check)
        pdfUrl = urlOption;
        try {
            const urlObj = new URL(pdfUrl);
            const pathParts = urlObj.pathname.split('/');
            const lastPart = pathParts[pathParts.length - 1];
            if (lastPart && lastPart.toLowerCase().endsWith('.pdf')) {
                pdfName = lastPart;
            } else {
                pdfName = 'downloaded_file.pdf';
            }
        } catch (e) {
            // Invalid URL format, fetch will likely fail later
            pdfName = 'downloaded_file.pdf';
        }
    }

    // 2. Defer (Public)
    await interaction.deferReply({ ephemeral: false });

    let browser;
    try {
        console.log(`Processing PDF: ${pdfName} from ${pdfUrl}`);

        // 3a. Helper: Convert Google Drive Links
        function getDirectDownloadUrl(url) {
            try {
                const urlObj = new URL(url);
                // Google Drive File View Link -> Direct Download
                if (urlObj.hostname.includes('drive.google.com') && urlObj.pathname.includes('/file/d/')) {
                    const idMatch = urlObj.pathname.match(/\/d\/([a-zA-Z0-9_-]+)/);
                    if (idMatch && idMatch[1]) {
                        console.log(`[Smart Link] Converting Google Drive link for ID: ${idMatch[1]}`);
                        return `https://drive.google.com/uc?export=download&id=${idMatch[1]}`;
                    }
                }
            } catch (e) {
                // Ignore invalid URLs, they will fail at fetch stage
            }
            return url;
        }

        const directUrl = getDirectDownloadUrl(pdfUrl);
        console.log(`Fetching: ${directUrl}`);

        // 3. Download PDF to Buffer
        let response = await fetch(directUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36' }
        });

        if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
                throw new Error("Access Denied. Please ensure the file is Public/Shared with 'Anyone with the link'.");
            }
            throw new Error(`Failed to download PDF (Status: ${response.status})`);
        }

        // 3b. Content-Type Validation & Drive Handling
        const contentType = response.headers.get('content-type');

        if (contentType && contentType.includes('text/html')) {
            // It's a webpage. Check if it's Google Drive Virus Warning or Login.
            const htmlText = await response.text();

            if (directUrl.includes('drive.google.com')) {
                // Check for Virus Scan Warning
                // Look for: /uc?export=download&confirm=XXXX
                const confirmMatch = htmlText.match(/confirm=([a-zA-Z0-9]+)/);
                if (confirmMatch && confirmMatch[1]) {
                    console.log(`[Smart Link] Virus scan warning detected. Bypassing with token: ${confirmMatch[1]}`);
                    const confirmUrl = `${directUrl}&confirm=${confirmMatch[1]}`;

                    // Retry fetch with confirmation
                    response = await fetch(confirmUrl, {
                        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36' }
                    });

                    if (!response.ok) throw new Error("Failed to download PDF after confirm bypass.");

                    // Re-check content type after bypass
                    if (response.headers.get('content-type').includes('text/html')) {
                        throw new Error("Still received webpage after bypass. File might be Private or too complex.");
                    }
                } else if (htmlText.includes('accounts.google.com') || htmlText.includes('Sign in')) {
                    throw new Error("Google Drive is asking for a Login. logic: File is likely PRIVATE. Please change to 'Anyone with the link'.");
                } else {
                    throw new Error("Google Drive returned a webpage but couldn't auto-download. Try a smaller file or a direct hosting link.");
                }
            } else {
                throw new Error("The link returned a WEBPAGE, not a PDF file. Please provide a DIRECT download link (ending in .pdf).");
            }
        }

        const pdfBuffer = await response.arrayBuffer();
        const pdfBase64 = Buffer.from(pdfBuffer).toString('base64');

        // 4. Launch Puppeteer
        browser = await puppeteer.launch({
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        });
        const page = await browser.newPage();

        // 5. Inject HTML with PDF.js (using CDN)
        const htmlContent = `
            <!DOCTYPE html>
            <html>
            <head>
                <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
                <script>
                    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
                </script>
                <style>body { margin: 0; background: white; }</style>
            </head>
            <body>
                <canvas id="the-canvas"></canvas>
            </body>
            </html>
        `;
        await page.setContent(htmlContent);

        // 6. Convert Pages to Images
        const maxPages = 40; // Increased limit for Thread support
        const images = [];

        // Get Page Count
        const pageCount = await page.evaluate(async (data) => {
            window.pdfDoc = await pdfjsLib.getDocument({ data: atob(data) }).promise;
            return window.pdfDoc.numPages;
        }, pdfBase64);

        const pagesToRender = Math.min(pageCount, maxPages);
        console.log(`PDF has ${pageCount} pages. Rendering first ${pagesToRender}...`);

        for (let i = 1; i <= pagesToRender; i++) {
            await page.evaluate(async (pageNumber) => {
                const page = await window.pdfDoc.getPage(pageNumber);
                const viewport = page.getViewport({ scale: 2.0 });
                const canvas = document.getElementById('the-canvas');
                const context = canvas.getContext('2d');
                canvas.height = viewport.height;
                canvas.width = viewport.width;

                await page.render({
                    canvasContext: context,
                    viewport: viewport
                }).promise;
            }, i);

            const element = await page.$('#the-canvas');
            const imageBuffer = await element.screenshot({ type: 'jpeg', quality: 85 });

            images.push({
                attachment: imageBuffer,
                name: `slide_${i}.jpg`
            });
        }

        await browser.close();

        if (images.length === 0) {
            throw new Error("No images were generated.");
        }

        // 7. Reply with Cover Page (Main Chat)
        // We only show the first page here to keep it clean.
        const coverBuffer = Buffer.from(images[0].attachment); // Copy for safety
        const message = await interaction.editReply({
            content: `✨ **${pdfName}** (Cover Page)`,
            files: [{ attachment: coverBuffer, name: images[0].name }]
        });

        // Small delay to ensure Discord registers the message fully before threading
        await new Promise(r => setTimeout(r, 1000));

        // 8. Create a Thread for the Full Gallery
        try {
            // Check if we can create threads (optional safety, but good to have)
            const threadName = `📄 ${pdfName.length > 90 ? pdfName.substring(0, 87) + '...' : pdfName}`;

            const thread = await message.startThread({
                name: threadName,
                autoArchiveDuration: 60, // Archives after 1 hour of inactivity
            });
            console.log(`Created thread: ${thread.name}`);

            // 9. Send Full Gallery to Thread (Grouped by 10)
            const chunkSize = 10;
            for (let i = 0; i < images.length; i += chunkSize) {
                // CRITICAL FIX: Deep Clone Buffers to prevent reuse errors
                const chunk = images.slice(i, i + chunkSize).map(img => ({
                    attachment: Buffer.from(img.attachment),
                    name: img.name
                }));

                await thread.send({
                    // Ensure the label doesn't show numbers higher than the total image count
                    content: `Slides ${i + 1} - ${Math.min(i + chunkSize, images.length)}`,
                    files: chunk
                });
            }

        } catch (threadError) {
            console.error("Failed to create thread:", threadError);
            await interaction.followUp({
                content: "⚠️ I couldn't create a thread! Do I have permission? Posting images here instead...",
                ephemeral: true
            });
            // Fallback: If thread fails, post chunks in main channel (or just error out gracefully)
            const chunkSize = 10;
            for (let i = 0; i < images.length; i += chunkSize) {
                // Create a NEW array of objects for this chunk (same as above)
                const chunk = images.slice(i, i + chunkSize).map(img => ({
                    attachment: Buffer.from(img.attachment),
                    name: img.name
                }));

                await interaction.followUp({
                    content: `Slides ${i + 1} - ${Math.min(i + chunkSize, images.length)}`,
                    files: chunk
                });
            }
        }

    } catch (error) {
        console.error("PDF Processing Error:", error);
        if (browser) await browser.close();
        await interaction.editReply({ content: "❌ Error processing PDF. It might be corrupt or huge." });
    }
});

process.on('unhandledRejection', error => console.error('Unhandled promise rejection:', error));
client.login(process.env.DISCORD_TOKEN);

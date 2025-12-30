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
        options: [{
            name: 'file',
            type: ApplicationCommandOptionType.Attachment,
            description: 'Upload your PDF file',
            required: true,
        }],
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

    // 0. Safety Check
    if (!attachment) {
        return interaction.reply({
            content: "❌ **Error**: Discord sent no file. Please restart your Discord client (Ctrl+R).",
            ephemeral: true
        });
    }

    // 1. Validation: Must be PDF
    if (attachment.contentType !== 'application/pdf') {
        return interaction.reply({ content: "❌ Please upload a **PDF** file.", ephemeral: true });
    }

    // 2. Defer (Public)
    await interaction.deferReply({ ephemeral: false });

    let browser;
    try {
        console.log(`Processing PDF: ${attachment.name}`);

        // 3. Download PDF to Buffer
        const response = await fetch(attachment.url);
        if (!response.ok) throw new Error("Failed to download PDF");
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
        const maxPages = 10;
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
            const imageBuffer = await element.screenshot({ type: 'png' });

            images.push({
                attachment: imageBuffer,
                name: `slide_${i}.png`
            });
        }

        await browser.close();

        if (images.length === 0) {
            throw new Error("No images were generated.");
        }

        // 7. Reply with Gallery
        await interaction.editReply({
            content: `✨ **${attachment.name}** (${images.length} slides)`,
            files: images
        });

    } catch (error) {
        console.error("PDF Processing Error:", error);
        if (browser) await browser.close();
        await interaction.editReply({ content: "❌ Error processing PDF. It might be corrupt or huge." });
    }
});

process.on('unhandledRejection', error => console.error('Unhandled promise rejection:', error));
client.login(process.env.DISCORD_TOKEN);

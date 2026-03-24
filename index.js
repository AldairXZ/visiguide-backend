require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const { Expo } = require('expo-server-sdk');

const app = express();
app.use(cors());
app.use(express.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false
  }
});

const expo = new Expo();

app.post('/api/registro', async (req, res) => {
  try {
    const { nombre, email, password } = req.body;
    const userExists = await pool.query('SELECT * FROM usuarios WHERE email = $1', [email]);
    
    if (userExists.rows.length > 0) {
      return res.status(400).json({ error: 'El correo ya está registrado.' });
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(password, salt);

    const newUser = await pool.query(
      'INSERT INTO usuarios (nombre, email, password_hash) VALUES ($1, $2, $3) RETURNING id, nombre, email',
      [nombre, email, password_hash]
    );

    res.json({ mensaje: 'Usuario registrado', usuario: newUser.rows[0] });
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Error al registrar.' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await pool.query('SELECT * FROM usuarios WHERE email = $1', [email]);
    
    if (user.rows.length === 0) {
      return res.status(400).json({ error: 'Usuario no encontrado.' });
    }

    const validPassword = await bcrypt.compare(password, user.rows[0].password_hash);
    if (!validPassword) {
      return res.status(400).json({ error: 'Contraseña incorrecta.' });
    }

    res.json({ mensaje: 'Login exitoso', usuario: { id: user.rows[0].id, email: user.rows[0].email, nombre: user.rows[0].nombre } });
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Error al iniciar sesión.' });
  }
});

app.get('/api/alertas/:codigo_serie', async (req, res) => {
  try {
    const { codigo_serie } = req.params;
    const query = `
      SELECT a.id, a.tipo_alerta, a.mensaje, a.fecha_creacion 
      FROM alertas a
      JOIN bastones b ON a.baston_id = b.id
      WHERE b.codigo_serie = $1
      ORDER BY a.fecha_creacion DESC;
    `;
    const result = await pool.query(query, [codigo_serie]);
    res.json(result.rows);
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Hubo un problema al obtener las alertas' });
  }
});

app.post('/api/vincular', async (req, res) => {
  try {
    const { codigo_serie, email_usuario } = req.body;
    const userQuery = await pool.query('SELECT id FROM usuarios WHERE email = $1', [email_usuario]);
    
    if (userQuery.rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }
    const usuario_id = userQuery.rows[0].id;

    const bastonQuery = await pool.query('SELECT id FROM bastones WHERE codigo_serie = $1', [codigo_serie]);
    if (bastonQuery.rows.length === 0) {
      return res.status(404).json({ error: 'Bastón no encontrado. Verifica el código de serie.' });
    }

    await pool.query(
      'UPDATE bastones SET usuario_id = $1, fecha_vinculacion = CURRENT_TIMESTAMP WHERE codigo_serie = $2',
      [usuario_id, codigo_serie]
    );
    res.json({ mensaje: 'Bastón vinculado exitosamente' });
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Hubo un error interno al intentar vincular.' });
  }
});

app.post('/api/guardar-token', async (req, res) => {
  try {
    const { email_usuario, push_token } = req.body;
    await pool.query('UPDATE usuarios SET push_token = $1 WHERE email = $2', [push_token, email_usuario]);
    res.json({ mensaje: 'Token guardado correctamente' });
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Error al guardar el token' });
  }
});

app.post('/api/alertas', async (req, res) => {
  try {
    const { codigo_serie, tipo_alerta, mensaje } = req.body;

    const bastonQuery = await pool.query(
      `SELECT b.id as baston_id, u.push_token 
       FROM bastones b 
       JOIN usuarios u ON b.usuario_id = u.id 
       WHERE b.codigo_serie = $1`, 
      [codigo_serie]
    );

    if (bastonQuery.rows.length === 0) {
      return res.status(404).json({ error: 'Bastón no encontrado o no vinculado' });
    }

    const { baston_id, push_token } = bastonQuery.rows[0];

    await pool.query(
      'INSERT INTO alertas (baston_id, tipo_alerta, mensaje) VALUES ($1, $2, $3)',
      [baston_id, tipo_alerta, mensaje]
    );

    if (push_token && Expo.isExpoPushToken(push_token)) {
      const messages = [{
        to: push_token,
        sound: 'default',
        title: `VisiGuide: ${tipo_alerta}`,
        body: mensaje,
        data: { codigo_serie },
      }];

      await expo.sendPushNotificationsAsync(messages);
    }

    res.json({ mensaje: 'Alerta registrada y notificación enviada' });
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Error al procesar la alerta' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Servidor VisiGuide corriendo en http://localhost:${PORT}`);
});